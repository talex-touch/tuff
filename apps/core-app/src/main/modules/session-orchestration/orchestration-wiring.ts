import type {
  AiAgentProfile,
  AiDelegationPlan,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunRecord
} from '@talex-touch/utils/types/ai-orchestrator'
import type {
  OrchestrationTaskUpdatedPayload,
  SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import type { MainDatabase } from '../../db/db-write'
import type {
  AiOrchestrationBridge,
  AiOrchestrationDelegatedNodeResult
} from '../ai/ai-cli-orchestrator'
import type { CliRuntimeKind, LiveCliKindCapabilitySnapshot } from '../ai/cli-runtime/types'
import type { PiRuntimeSteerItem } from '../ai/pi-agent-runtime-protocol'
import type { GitWorktreeManager } from '../ai/worktree'
import type {
  WorkspaceOrchestratedTurnRequest,
  WorkspaceOrchestratedTurnSettlement,
  WorkspaceOrchestratedTurnSubmission
} from '../conversation/workspace-runner'
import type { IssuedOrchestrationSessionEndpoint, McpHostModule } from '../mcp-host'
import type { OrchestrationMcpDispatcher } from '../mcp-host/orchestrator-mcp-tools'
import type { SessionTokenScope } from '../mcp-host/session-token-registry'
import type { ToolConfirmationObserver, ToolGatewayModule } from '../tool-gateway'
import { randomUUID } from 'node:crypto'
import {
  isTerminalOrchestrationTaskStatus,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'
import { eq } from 'drizzle-orm'
import { projects } from '../../db/schema'
import { createLogger } from '../../utils/logger'
import { CLI_DRIVER_REGISTRY, resolveCliProfileKind } from '../ai/cli-runtime/driver-resolver'
import { readSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import { isGitWorktreeError } from '../ai/worktree/types'
import {
  createHostHumanCaller,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from './errors'
import type { SessionOrchestrationModule } from './index'
import {
  buildBuiltinExecutorDescriptors,
  DEFAULT_PI_EXECUTOR_PROFILE_ID,
  type SessionDispatchRequest,
  type SessionDispatchResult,
  type SessionExecutionAdapter,
  type SessionExecutorDescriptor
} from './session-bus-service'

const wiringLog = createLogger('session-orchestration:wiring')

/**
 * Subset of `AiCliOrchestrator` required by the L2 Session Control Plane execution adapter.
 * Keeps `orchestration-wiring.ts` cleanly injectable for hermetic E2E / interop tests.
 */
export interface OrchestrationAiRuntimeTarget {
  executeOrchestrated: (
    request: AiOrchestratorExecuteRequest,
    scope: Omit<SessionTokenScope, 'callerRunId'>,
    options?: { runId?: string }
  ) => Promise<AiOrchestratorRunRecord>
  syncRunSteers: (runId: string, items: PiRuntimeSteerItem[]) => boolean
  appendRunSteer?: (runId: string, item: PiRuntimeSteerItem) => boolean
  cancelRun: (runId: string) => Promise<boolean>
  listProfiles: () => Promise<AiAgentProfile[]>
  getRun?: (runId: string) => Promise<AiOrchestratorRunRecord | null>
  getLiveCliCapabilitiesByKind?: () => Partial<
    Record<CliRuntimeKind, LiveCliKindCapabilitySnapshot>
  >
  getActiveOrchestrationTokenSecrets?: () => string[]
  revokeSessionOrchestrationEndpoint?: (sessionId: string) => void
  setOrchestrationBridge: (bridge: AiOrchestrationBridge | null) => void
}

export interface OrchestrationWorktreeTarget extends Pick<
  GitWorktreeManager,
  'acquireWorktree' | 'inspectWorktree' | 'releaseWorktree' | 'getLease'
> {
  listLeases?: GitWorktreeManager['listLeases']
  getWorktreeDiff?: GitWorktreeManager['getWorktreeDiff']
}

export interface OrchestrationToolGatewayTarget extends Pick<
  ToolGatewayModule,
  'registerConfirmationObserver' | 'getRuntimeConfig'
> {
  hasPendingConfirmation?: ToolGatewayModule['hasPendingConfirmation']
  resolveConfirmation?: ToolGatewayModule['resolveConfirmation']
}

/**
 * Minimal subset of `ConversationWorkspaceRunner` required to route delegated workers,
 * `tuff_session_send` follow-ups, and reactive parent continuation wakeups through the
 * single authoritative Workspace turn queue and streaming broadcast spine.
 */
export interface OrchestrationWorkspaceRunnerTarget {
  submitOrchestratedTurn: (
    request: WorkspaceOrchestratedTurnRequest
  ) => Promise<WorkspaceOrchestratedTurnSubmission>
  getActiveRunId?: (conversationId: string) => string | null
  pauseByRunId?: (runId: string) => Promise<boolean>
  hasQueuedSessionInput?: (conversationId: string) => boolean | Promise<boolean>
}

export interface OrchestrationMcpHostTarget extends Pick<
  McpHostModule,
  | 'setOrchestrationDispatcher'
  | 'setSessionOrchestrationEnabledCheck'
  | 'isOrchestrationAvailable'
  | 'issueOrchestrationSessionToken'
  | 'revokeOrchestrationSessionTokens'
  | 'getActiveServerConfig'
> {
  suspendOrchestrationSessionToken?: McpHostModule['suspendOrchestrationSessionToken']
  resumeOrchestrationSessionToken?: McpHostModule['resumeOrchestrationSessionToken']
}

export interface OrchestrationWiringDeps {
  sessionOrchestration: SessionOrchestrationModule
  mcpHost: OrchestrationMcpHostTarget
  aiOrchestrator: OrchestrationAiRuntimeTarget
  toolGateway: OrchestrationToolGatewayTarget
  worktreeManager: OrchestrationWorktreeTarget
  workspaceRunner?:
    | OrchestrationWorkspaceRunnerTarget
    | (() => OrchestrationWorkspaceRunnerTarget | null | undefined)
  /**
   * When true (default production wiring), dispatch fails closed instead of falling back
   * to the legacy non-workspace execution path if `workspaceRunner` is absent.
   */
  requireWorkspaceRunner?: boolean
  getDb?: () => MainDatabase | null
  isLocalCliProfileAvailable?: (profileId: string) => boolean | undefined
  resolveSessionCwd?: (sessionId: string, runId?: string) => Promise<string | null> | string | null
  extraSecrets?: () => readonly string[]
  clock?: OrchestrationClock
}

export interface WiredSessionOrchestrationRuntime {
  dispatcher: OrchestrationMcpDispatcher
  adapter: SessionExecutionAdapter
  waitForIdle: () => Promise<void>
  dispose: () => void
}

/**
 * Converts a server-verified per-session memory token scope into an authoritative
 * L2 control-plane {@link OrchestrationCallerContext}. Never reads untrusted model input.
 */
export function toSessionCallerContext(scope: SessionTokenScope): OrchestrationCallerContext {
  const environmentId = scope.environmentId?.trim()
  return {
    kind: 'session',
    sessionId: scope.callerSessionId,
    runId: scope.callerRunId,
    runGroupId: scope.runGroupId,
    ...(environmentId ? { environmentId } : {}),
    permissionCeiling: scope.permissionCeiling,
    hopDepth: scope.hopDepth
  }
}

async function resolveProjectRootPath(
  getDb: (() => MainDatabase | null) | undefined,
  projectId: string | null
): Promise<string | null> {
  if (!projectId || !getDb) return null
  try {
    const db = getDb()
    if (!db) return null
    const rows = await db
      .select({ rootPath: projects.rootPath })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)
    const rootPath = rows[0]?.rootPath?.trim()
    return rootPath || null
  } catch {
    return null
  }
}

function topologicallySortDelegationNodes(plan: AiDelegationPlan): AiDelegationPlan['nodes'] {
  const remaining = new Map(plan.nodes.map((node) => [node.nodeId, node]))
  const ordered: AiDelegationPlan['nodes'] = []
  const resolved = new Set<string>()
  while (remaining.size > 0) {
    const ready = Array.from(remaining.values()).filter((node) =>
      node.dependsOn.every((dep) => resolved.has(dep))
    )
    if (ready.length === 0) {
      throw new Error('Delegation plan contains a dependency cycle')
    }
    for (const node of ready) {
      ordered.push(node)
      remaining.delete(node.nodeId)
      resolved.add(node.nodeId)
    }
  }
  return ordered
}

interface QueuedSessionDispatch {
  queueId: string
  request: SessionDispatchRequest
}

/**
 * Wires all Phase 2C cross-module main-process boundaries synchronously (zero startup `await`):
 * 1. `sessionOrchestrationModule` <-> `mcpHostModule` (all Orchestrator MCP tools + guide doc + beta gate)
 * 2. `sessionOrchestrationModule.setSecretProvider(...)` (safe in-memory runtime secret redaction)
 * 3. `sessionOrchestrationModule.setExecutionAdapter(...)` <-> `aiCliOrchestrator` + `gitWorktreeManager`
 * 4. `aiCliOrchestrator.setOrchestrationBridge(...)` (scoped token auto-injection for CLI & Pi + `agent.delegate` DAG bridge)
 * 5. `toolGatewayModule.registerConfirmationObserver(...)` (mirrors pending confirmations into `HumanInboxService`)
 */
export function wireSessionOrchestrationRuntime(
  deps: OrchestrationWiringDeps
): WiredSessionOrchestrationRuntime {
  const { sessionOrchestration, mcpHost, aiOrchestrator, toolGateway, worktreeManager, getDb } =
    deps
  const isLocalCliProfileAvailable = deps.isLocalCliProfileAvailable ?? (() => undefined)
  const clock: OrchestrationClock = deps.clock ?? systemOrchestrationClock
  const resolveWorkspaceRunner = (): OrchestrationWorkspaceRunnerTarget | null => {
    if (!deps.workspaceRunner) return null
    return typeof deps.workspaceRunner === 'function'
      ? (deps.workspaceRunner() ?? null)
      : deps.workspaceRunner
  }

  const sessionCwdBySession = new Map<string, string>()
  const worktreePathToRepoRoot = new Map<string, string>()
  const activeRunBySession = new Map<string, string>()
  const queuedDispatchesBySession = new Map<string, QueuedSessionDispatch[]>()
  const inFlightExecutions = new Set<Promise<void>>()
  const taskDispatchBarriers = new Map<string, PromiseWithResolvers<void>>()
  const mirroredRequestToInboxId = new Map<string, Promise<string | null>>()
  let disposed = false

  const rememberSessionCwd = (sessionId: string, cwd: string | null | undefined): void => {
    const trimmed = typeof cwd === 'string' ? cwd.trim() : ''
    if (trimmed) {
      sessionCwdBySession.set(sessionId, trimmed)
    }
  }

  const resolveCallerCwd = async (sessionId: string, runId?: string): Promise<string | null> => {
    if (deps.resolveSessionCwd) {
      const injected = await deps.resolveSessionCwd(sessionId, runId)
      if (typeof injected === 'string' && injected.trim()) {
        return injected.trim()
      }
    }

    const remembered =
      sessionCwdBySession.get(sessionId) ?? sessionOrchestration.sessionBus.getSessionCwd(sessionId)
    if (remembered) return remembered

    const sessionRecord = await sessionOrchestration.store.getSessionRecord(sessionId)
    if (sessionRecord?.worktreeId) {
      const lease = worktreeManager.getLease(sessionRecord.worktreeId)
      if (lease?.worktreePath) return lease.worktreePath
    }

    if (runId && aiOrchestrator.getRun) {
      const runRecord = await aiOrchestrator.getRun(runId).catch(() => null)
      if (runRecord?.cwd) return runRecord.cwd
    }

    if (sessionRecord?.projectId) {
      const projectRoot = await resolveProjectRootPath(getDb, sessionRecord.projectId)
      if (projectRoot) return projectRoot
    }

    if (sessionRecord?.parentSessionId) {
      const parentCwd =
        sessionCwdBySession.get(sessionRecord.parentSessionId) ??
        sessionOrchestration.sessionBus.getSessionCwd(sessionRecord.parentSessionId)
      if (parentCwd) return parentCwd
      const parentRecord = await sessionOrchestration.store.getSessionRecord(
        sessionRecord.parentSessionId
      )
      if (parentRecord?.projectId) {
        const parentProjectRoot = await resolveProjectRootPath(getDb, parentRecord.projectId)
        if (parentProjectRoot) return parentProjectRoot
      }
    }

    return null
  }

  // Subscribe to task state updates so fast/stub executors never race ahead of
  // `TaskDagEngine.transitionTask(taskId, 'dispatched')`.
  const disposeTaskListener = sessionOrchestration.onTaskUpdated(
    (payload: OrchestrationTaskUpdatedPayload) => {
      if (payload.task.status !== 'ready') {
        const barrier = taskDispatchBarriers.get(payload.task.id)
        if (barrier) {
          taskDispatchBarriers.delete(payload.task.id)
          barrier.resolve()
        }
      }
    }
  )

  const waitUntilTaskLeftReady = async (taskId: string): Promise<boolean> => {
    const existing = await sessionOrchestration.store.getTask(taskId)
    if (!existing) return false
    if (existing.status === 'ready') {
      let barrier = taskDispatchBarriers.get(taskId)
      if (!barrier) {
        barrier = Promise.withResolvers<void>()
        taskDispatchBarriers.set(taskId, barrier)
      }
      await barrier.promise
    }
    const after = await sessionOrchestration.store.getTask(taskId)
    return Boolean(after && !isTerminalOrchestrationTaskStatus(after.status))
  }

  const settleExecutionOutcome = async (
    request: SessionDispatchRequest,
    runId: string,
    outcome: {
      status: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'steered'
      output: string
      error?: string
      viaWorkspace: boolean
    }
  ): Promise<void> => {
    if (disposed) return
    const trimmedOutput = outcome.output.trim()

    if (!outcome.viaWorkspace && trimmedOutput) {
      await sessionOrchestration.store.appendConversationMessage(request.sessionId, {
        role: 'assistant',
        content: trimmedOutput,
        status: outcome.status === 'completed' ? 'complete' : 'failed',
        meta: {
          runId,
          executorProfileId: request.executorProfileId,
          ...(request.taskId ? { taskId: request.taskId } : {})
        }
      })
    }

    if (outcome.status === 'steered') {
      return
    }

    // If the human explicitly handed this session off to Herdr interactive terminal,
    // pausing the managed run must NOT mark the task failed/cancelled or clear `handed_off`.
    if (sessionOrchestration.isSessionHandedOff(request.sessionId)) {
      return
    }

    if (request.taskId) {
      const latestTask = await sessionOrchestration.store.getTask(request.taskId)
      if (!latestTask || isTerminalOrchestrationTaskStatus(latestTask.status)) {
        return
      }
      // Worker deliberately paused via `tuff_worker_ask(blocking: true)` or surface-unavailable
      // permission approval: stay in `waiting_human` until human/parent resumes it.
      if (latestTask.status === 'waiting_human') {
        return
      }
      // Reject late settlements from superseded attempts/runs (`attemptId` / `latestRunId` guard).
      if (latestTask.latestRunId && latestTask.latestRunId !== runId) {
        return
      }
      if (outcome.status === 'completed') {
        try {
          await sessionOrchestration.taskDag.completeTask(
            request.taskId,
            {
              summary: trimmedOutput || 'Completed'
            },
            { expectedRunId: runId }
          )
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          await sessionOrchestration.taskDag
            .failTask(request.taskId, message, undefined, { expectedRunId: runId })
            .catch(() => undefined)
        }
      } else if (outcome.status === 'cancelled') {
        await sessionOrchestration.taskDag
          .cancelTask(
            createHostHumanCaller(),
            {
              taskId: request.taskId,
              reason: outcome.error || 'Workspace turn cancelled'
            },
            { expectedRunId: runId }
          )
          .catch(() => undefined)
        return
      } else {
        await sessionOrchestration.taskDag
          .failTask(
            request.taskId,
            outcome.error || `Run ended with status ${outcome.status}`,
            undefined,
            { expectedRunId: runId }
          )
          .catch(() => undefined)
      }
    } else if (activeRunBySession.get(request.sessionId) === runId) {
      const latestSession = await sessionOrchestration.store.getSessionRecord(request.sessionId)
      if (activeRunBySession.get(request.sessionId) !== runId) {
        return
      }
      if (
        latestSession &&
        (outcome.viaWorkspace
          ? latestSession.state !== 'waiting_human'
          : latestSession.state === 'working')
      ) {
        const nextState =
          outcome.status === 'completed'
            ? 'idle'
            : outcome.status === 'cancelled'
              ? 'cancelled'
              : 'failed'
        await sessionOrchestration.sessionBus.updateSessionState(request.sessionId, {
          state: nextState,
          activeRunId: null
        })
      }
    }
  }

  const dispatchViaWorkspaceRunner = async (
    request: SessionDispatchRequest,
    runId: string,
    workspaceRunner: OrchestrationWorkspaceRunnerTarget,
    isControlPlaneContinuation: boolean
  ): Promise<SessionDispatchResult> => {
    // Control-plane continuations (wakeup / human_answer) must always be admitted as tagged
    // user messages (`meta.orchestrationInternal: true`), never folded into steer parts on
    // an existing assistant message. Preserve mid-turn steering for ordinary sends.
    const workspaceDispatchMode =
      isControlPlaneContinuation && request.mode === 'steer' ? 'queue' : request.mode

    const sessionRecord = await sessionOrchestration.store.getSessionRecord(request.sessionId)
    const environmentId = sessionRecord?.environmentId || 'local'
    const effectiveCwd =
      request.worktreePath ?? request.cwd ?? (await resolveCallerCwd(request.sessionId))
    if (effectiveCwd) {
      rememberSessionCwd(request.sessionId, effectiveCwd)
    }

    const settled = Promise.withResolvers<void>()
    let resolved = false
    const finishTracking = (): void => {
      if (resolved) return
      resolved = true
      if (activeRunBySession.get(request.sessionId) === runId) {
        activeRunBySession.delete(request.sessionId)
      }
      settled.resolve()
    }

    const trackedSettlement = settled.promise.finally(() => {
      inFlightExecutions.delete(trackedSettlement)
    })
    inFlightExecutions.add(trackedSettlement)

    try {
      const submission = await workspaceRunner.submitOrchestratedTurn({
        conversationId: request.sessionId,
        title: sessionRecord?.title,
        projectId: sessionRecord?.projectId ?? null,
        prompt: request.prompt,
        profileId: request.executorProfileId,
        model: request.model ?? null,
        cwd: effectiveCwd,
        mode: workspaceDispatchMode,
        runId,
        orchestrationScope: {
          callerSessionId: request.sessionId,
          permissionCeiling: request.permissionCeiling,
          hopDepth: request.hopDepth,
          runGroupId: request.runGroupId,
          environmentId
        },
        metadata: {
          bridgeTuffMcp: true,
          ...(request.model ? { model: request.model } : {}),
          ...(request.worktreeId ? { worktreeId: request.worktreeId } : {}),
          ...(request.taskId ? { taskId: request.taskId } : {}),
          ...(request.dispatchKind ? { dispatchKind: request.dispatchKind } : {}),
          ...(request.upstreamTasks ? { upstreamTasks: request.upstreamTasks } : {}),
          ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
          ...(request.freshContext ? { freshContext: true } : {})
        },
        dispatchKind: request.dispatchKind,
        taskId: request.taskId ?? null,
        ...(request.taskId
          ? {
              beforeExecute: async () => {
                // Preserve the task-dispatch barrier before the worker begins execution,
                // without delaying synchronous admission verification.
                await Promise.resolve()
                if (disposed) return false
                return await waitUntilTaskLeftReady(request.taskId!)
              }
            }
          : {}),
        onStarted: () => {
          activeRunBySession.set(request.sessionId, runId)
        },
        onSettled: async (settlement: WorkspaceOrchestratedTurnSettlement) => {
          try {
            await settleExecutionOutcome(request, settlement.runId ?? runId, {
              status: settlement.status,
              output: settlement.output,
              error: settlement.error,
              viaWorkspace: true
            })
          } finally {
            finishTracking()
          }
        }
      })

      if (submission.disposition === 'duplicate') {
        finishTracking()
      } else if (submission.disposition === 'started' && !resolved) {
        activeRunBySession.set(request.sessionId, runId)
      }

      return {
        accepted: true,
        mode: submission.disposition === 'queued' ? 'queue' : workspaceDispatchMode,
        runId: submission.disposition === 'started' ? (submission.runId ?? runId) : null,
        queueId: submission.queueId
      }
    } catch (error) {
      finishTracking()
      throw error
    }
  }

  const launchExecution = (request: SessionDispatchRequest, runId: string): void => {
    const execution = (async () => {
      try {
        // Yield a microtask so `dispatchSession` returns immediately and `TaskDagEngine`
        // persists `status = 'dispatched'` before the worker executes.
        await Promise.resolve()
        if (disposed) return

        if (request.taskId) {
          const stillActive = await waitUntilTaskLeftReady(request.taskId)
          if (!stillActive || disposed) return
        }

        const sessionRecord = await sessionOrchestration.store.getSessionRecord(request.sessionId)
        const environmentId = sessionRecord?.environmentId || 'local'
        const effectiveCwd =
          request.worktreePath ?? request.cwd ?? (await resolveCallerCwd(request.sessionId))
        if (effectiveCwd) {
          rememberSessionCwd(request.sessionId, effectiveCwd)
        }

        const runRecord = await aiOrchestrator.executeOrchestrated(
          {
            objective: request.prompt,
            profileId: request.executorProfileId,
            sessionId: request.sessionId,
            ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
            metadata: {
              bridgeTuffMcp: true,
              ...(request.model ? { model: request.model } : {}),
              ...(request.worktreeId ? { worktreeId: request.worktreeId } : {}),
              ...(request.taskId ? { taskId: request.taskId } : {}),
              ...(request.dispatchKind ? { dispatchKind: request.dispatchKind } : {}),
              ...(request.upstreamTasks ? { upstreamTasks: request.upstreamTasks } : {}),
              ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
              ...(request.freshContext ? { freshContext: true } : {})
            }
          },
          {
            callerSessionId: request.sessionId,
            permissionCeiling: request.permissionCeiling,
            hopDepth: request.hopDepth,
            runGroupId: request.runGroupId,
            environmentId
          },
          { runId }
        )

        if (disposed) return

        const outcomeStatus =
          runRecord.status === 'completed'
            ? 'completed'
            : runRecord.status === 'cancelled'
              ? 'cancelled'
              : runRecord.status === 'interrupted'
                ? 'interrupted'
                : 'failed'
        await settleExecutionOutcome(request, runRecord.id, {
          status: outcomeStatus,
          output: typeof runRecord.output === 'string' ? runRecord.output : '',
          error: runRecord.error || `Run ended with status ${runRecord.status}`,
          viaWorkspace: false
        })
      } catch (error) {
        if (disposed) return
        const message = error instanceof Error ? error.message : String(error)
        wiringLog.warn('Orchestrated session execution failed', {
          meta: {
            sessionId: request.sessionId,
            runId,
            taskId: request.taskId ?? undefined
          },
          error: message
        })
        await settleExecutionOutcome(request, runId, {
          status: 'failed',
          output: '',
          error: message,
          viaWorkspace: false
        }).catch(() => undefined)
      } finally {
        if (activeRunBySession.get(request.sessionId) === runId) {
          activeRunBySession.delete(request.sessionId)
        }
        if (!disposed) {
          const queued = queuedDispatchesBySession.get(request.sessionId)
          if (queued && queued.length > 0 && !activeRunBySession.has(request.sessionId)) {
            const next = queued.shift()!
            if (queued.length === 0) {
              queuedDispatchesBySession.delete(request.sessionId)
            }
            const nextRunId = `orch_run_${randomUUID()}`
            activeRunBySession.set(request.sessionId, nextRunId)
            void sessionOrchestration.sessionBus
              .updateSessionState(request.sessionId, { state: 'working', activeRunId: nextRunId })
              .catch(() => undefined)
            launchExecution(next.request, nextRunId)
          }
        }
      }
    })()

    inFlightExecutions.add(execution)
    void execution
      .catch(() => undefined)
      .finally(() => {
        inFlightExecutions.delete(execution)
      })
  }

  // 1. Execution Adapter (`SessionOrchestrationModule` -> `AiCliOrchestrator` + `GitWorktreeManager`)
  const adapter: SessionExecutionAdapter = {
    async listExecutors(environmentId = 'local'): Promise<SessionExecutorDescriptor[]> {
      if (environmentId !== 'local') {
        return []
      }
      const builtins = buildBuiltinExecutorDescriptors('local')
      const [profiles, liveCliCaps] = await Promise.all([
        aiOrchestrator.listProfiles().catch(() => [] as AiAgentProfile[]),
        Promise.resolve(aiOrchestrator.getLiveCliCapabilitiesByKind?.() ?? {})
      ])
      const profilesById = new Map(profiles.map((profile) => [profile.id, profile]))

      return builtins.map((descriptor) => {
        const persistedProfile = profilesById.get(descriptor.profileId)
        const cliKind = resolveCliProfileKind(descriptor.profileId)
        const liveCap = cliKind ? liveCliCaps[cliKind] : undefined

        let available = descriptor.available
        let unavailableReason = descriptor.unavailableReason

        if (persistedProfile && !persistedProfile.enabled) {
          available = false
          unavailableReason = `Executor profile '${descriptor.profileId}' is disabled`
        } else if (cliKind) {
          const probeAvailability = isLocalCliProfileAvailable(descriptor.profileId)
          if (probeAvailability === false) {
            available = false
            unavailableReason = CLI_DRIVER_REGISTRY[cliKind].notFoundMessage
          }
        }

        const mergedModels = Array.from(
          new Set([
            ...(liveCap?.models ?? []),
            ...(persistedProfile?.modelPreference ?? []),
            ...descriptor.models
          ])
        ).filter((value) => typeof value === 'string' && value.trim().length > 0)

        const supportsSteer =
          descriptor.profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID
            ? true
            : typeof liveCap?.supportsSteering === 'boolean'
              ? liveCap.supportsSteering
              : descriptor.supportsSteer

        const readinessStage = !available
          ? ('unavailable' as const)
          : descriptor.profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID
            ? ('http_mcp_ready' as const)
            : (liveCap?.readinessStage ?? ('binary_found' as const))

        const protocol =
          descriptor.profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID
            ? 'pi-in-process'
            : liveCap?.protocol

        const supportsHttpMcp =
          descriptor.profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID
            ? true
            : typeof liveCap?.supportsHttpMcp === 'boolean'
              ? liveCap.supportsHttpMcp
              : undefined

        return {
          ...descriptor,
          available,
          ...(unavailableReason ? { unavailableReason } : {}),
          readinessStage,
          ...(protocol ? { protocol } : {}),
          ...(typeof supportsHttpMcp === 'boolean' ? { supportsHttpMcp } : {}),
          models: mergedModels,
          supportsSteer
        }
      })
    },

    async dispatchSession(request: SessionDispatchRequest): Promise<SessionDispatchResult> {
      // Enforce `AGENTS.md`: only explicit Main-authorized scheduler profile IDs may execute.
      const authorizedProfileId = readSchedulerProfileAuthority(request.invokeOptions)
      if (authorizedProfileId !== request.executorProfileId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.ExecutorProfileInvalid,
          `Dispatch for '${request.executorProfileId}' lacks matching Main scheduler profile authority`
        )
      }

      rememberSessionCwd(request.sessionId, request.worktreePath ?? request.cwd)

      const workspaceRunner = resolveWorkspaceRunner()
      const isControlPlaneContinuation =
        request.dispatchKind === 'continuation_wakeup' || request.dispatchKind === 'human_answer'

      if (request.mode === 'steer' && (!workspaceRunner || !isControlPlaneContinuation)) {
        const activeRunId =
          workspaceRunner?.getActiveRunId?.(request.sessionId) ??
          activeRunBySession.get(request.sessionId) ??
          (await sessionOrchestration.store.getSessionRecord(request.sessionId))?.activeRunId
        if (activeRunId) {
          const steerItem: PiRuntimeSteerItem = {
            id: `steer_${randomUUID()}`,
            text: request.prompt,
            createdAt: clock.now()
          }
          const steered =
            typeof aiOrchestrator.appendRunSteer === 'function'
              ? aiOrchestrator.appendRunSteer(activeRunId, steerItem)
              : aiOrchestrator.syncRunSteers(activeRunId, [steerItem])
          if (steered) {
            await sessionOrchestration.store.appendConversationMessage(request.sessionId, {
              role: 'user',
              content: request.prompt,
              status: 'complete',
              meta: {
                orchestrationDispatchKind: request.dispatchKind ?? 'send',
                executorProfileId: request.executorProfileId,
                runGroupId: request.runGroupId,
                ...(request.taskId ? { taskId: request.taskId } : {}),
                ...(isControlPlaneContinuation ? { orchestrationInternal: true } : {})
              }
            })
            return {
              accepted: true,
              mode: 'steer',
              runId: activeRunId,
              queueId: null
            }
          }
          if (!isControlPlaneContinuation) {
            throw new SessionOrchestrationError(
              SessionOrchestrationErrorCode.InvalidInput,
              `Active run '${activeRunId}' for session '${request.sessionId}' declined mid-turn steering`
            )
          }
        } else if (!isControlPlaneContinuation) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            `Session '${request.sessionId}' has no active run to steer`
          )
        }
      }

      if (workspaceRunner) {
        const runId = request.runId?.trim() || `orch_run_${randomUUID()}`
        return await dispatchViaWorkspaceRunner(
          request,
          runId,
          workspaceRunner,
          isControlPlaneContinuation
        )
      }

      if (deps.requireWorkspaceRunner) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.ExecutorUnavailable,
          'ConversationWorkspaceRunner is not available for session orchestration dispatch'
        )
      }

      await sessionOrchestration.store.appendConversationMessage(request.sessionId, {
        role: 'user',
        content: request.prompt,
        status: 'complete',
        meta: {
          orchestrationDispatchKind: request.dispatchKind ?? 'send',
          executorProfileId: request.executorProfileId,
          runGroupId: request.runGroupId,
          ...(request.taskId ? { taskId: request.taskId } : {}),
          ...(isControlPlaneContinuation ? { orchestrationInternal: true } : {})
        }
      })

      if (request.mode === 'queue' && activeRunBySession.has(request.sessionId)) {
        const queueId = `queue_${randomUUID()}`
        const bucket = queuedDispatchesBySession.get(request.sessionId) ?? []
        bucket.push({ queueId, request })
        queuedDispatchesBySession.set(request.sessionId, bucket)
        return {
          accepted: true,
          mode: 'queue',
          runId: activeRunBySession.get(request.sessionId) ?? null,
          queueId
        }
      }

      const runId = request.runId?.trim() || `orch_run_${randomUUID()}`
      activeRunBySession.set(request.sessionId, runId)
      launchExecution(request, runId)
      return {
        accepted: true,
        mode: request.mode,
        runId,
        queueId: null
      }
    },

    isRunActive(runId: string, sessionId?: string): boolean {
      const target = runId.trim()
      if (!target) return false
      if (sessionId) {
        return activeRunBySession.get(sessionId) === target
      }
      for (const activeId of activeRunBySession.values()) {
        if (activeId === target) return true
      }
      return false
    },

    async hasQueuedSessionInput(sessionId: string): Promise<boolean> {
      if ((queuedDispatchesBySession.get(sessionId)?.length ?? 0) > 0) return true
      return (await resolveWorkspaceRunner()?.hasQueuedSessionInput?.(sessionId)) ?? false
    },

    async getLatestAssistantSummary(sessionId: string): Promise<string | null> {
      const messages = await sessionOrchestration.store.listConversationMessages(sessionId)
      const latest = [...messages].reverse().find((message) => message.role === 'assistant')
      return latest ? latest.content : null
    },

    async cancelRun(runId: string): Promise<boolean> {
      for (const [sessionId, activeRunId] of activeRunBySession.entries()) {
        if (activeRunId === runId) {
          activeRunBySession.delete(sessionId)
          queuedDispatchesBySession.delete(sessionId)
        }
      }
      const workspaceRunner = resolveWorkspaceRunner()
      const pausedWorkspace = workspaceRunner?.pauseByRunId
        ? await workspaceRunner.pauseByRunId(runId).catch(() => false)
        : false
      const cancelledAi = await aiOrchestrator.cancelRun(runId)
      return pausedWorkspace || cancelledAi
    },

    async acquireWorktree(options) {
      try {
        // Unwrap managed worktree paths back to their underlying git repository root so
        // sessions running inside a worktree (e.g. after `tuff_worktree_handoff` or inside
        // a delegated worker) can cleanly acquire sibling worktrees without nesting.
        let effectiveRepoRoot = worktreePathToRepoRoot.get(options.repoRoot) ?? options.repoRoot
        if (
          effectiveRepoRoot === options.repoRoot &&
          typeof worktreeManager.listLeases === 'function'
        ) {
          const matchedLease = worktreeManager
            .listLeases()
            .find((lease) => lease.worktreePath === options.repoRoot)
          if (matchedLease?.repoRoot) {
            effectiveRepoRoot = matchedLease.repoRoot
          }
        }
        const lease = await worktreeManager.acquireWorktree({
          runId: options.runId ?? `orch_${randomUUID()}`,
          conversationId: options.sessionId,
          repoRoot: effectiveRepoRoot,
          ...(options.baseRef ? { baseRef: options.baseRef } : {}),
          ...(options.slug ? { branchPrefix: `tuff/${options.slug}` } : {})
        })
        worktreePathToRepoRoot.set(lease.worktreePath, lease.repoRoot)
        rememberSessionCwd(options.sessionId, lease.worktreePath)
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef
        }
      } catch (error) {
        const message = isGitWorktreeError(error)
          ? `${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error)
        throw new SessionOrchestrationError(SessionOrchestrationErrorCode.WorktreeError, message)
      }
    },

    async releaseWorktreeIfClean(worktreeId: string) {
      try {
        const status = await worktreeManager.inspectWorktree(worktreeId)
        if (status.dirty) {
          return { removed: false, dirty: true }
        }
        const result = await worktreeManager.releaseWorktree(worktreeId, { force: false })
        return { removed: result.removed, dirty: false }
      } catch (error) {
        if (isGitWorktreeError(error) && error.code === 'WORKTREE_DIRTY') {
          return { removed: false, dirty: true }
        }
        return { removed: false, dirty: false }
      }
    },

    async getWorktreeInfo(worktreeId: string) {
      const lease = worktreeManager.getLease(worktreeId)
      if (!lease) return null
      return {
        branch: lease.branchName ?? lease.baseRef,
        path: lease.worktreePath
      }
    },

    async getWorktreeDiff(worktreeId: string, options?: { maxBytes?: number }) {
      if (typeof worktreeManager.getWorktreeDiff !== 'function') {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.WorktreeError,
          'Worktree diff inspection is unavailable on this worktree manager'
        )
      }
      try {
        const diff = await worktreeManager.getWorktreeDiff(worktreeId, options)
        const lease = worktreeManager.getLease(worktreeId)
        return {
          worktreeId: diff.worktreeId,
          branch: diff.status.branchName ?? lease?.baseRef ?? diff.status.headCommit,
          dirty: diff.status.dirty,
          changedFiles: diff.status.changedFiles.map((file) => ({
            path: file.path,
            status: file.untracked
              ? '?'
              : `${file.indexStatus}${file.worktreeStatus}`.trim() || file.kind,
            untracked: file.untracked
          })),
          patch: diff.patch,
          truncated: diff.truncated,
          byteLength: diff.byteLength
        }
      } catch (error) {
        const message = isGitWorktreeError(error)
          ? `${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error)
        throw new SessionOrchestrationError(SessionOrchestrationErrorCode.WorktreeError, message)
      }
    },

    revokeSessionToken(sessionId: string): void {
      aiOrchestrator.revokeSessionOrchestrationEndpoint?.(sessionId)
      mcpHost.revokeOrchestrationSessionTokens(sessionId)
    },

    async getProjectConfig(projectId: string) {
      return await sessionOrchestration.projectLifecycle.getProjectConfigById(projectId)
    },

    async getDefaultStartFromOrigin(environmentId?: string) {
      return await sessionOrchestration.environmentFederation.getDefaultStartFromOrigin(
        environmentId
      )
    },

    async inspectWorktreeStatus(worktreeId: string) {
      try {
        const st = await worktreeManager.inspectWorktree(worktreeId)
        const lease = worktreeManager.getLease(worktreeId)
        return {
          worktreeId: st.worktreeId,
          worktreePath: st.worktreePath,
          branch: st.branchName,
          projectRoot: lease?.repoRoot ?? null,
          dirty: st.dirty,
          ahead: 0,
          behind: 0
        }
      } catch {
        return null
      }
    }
  }

  // 2. Orchestrator MCP Dispatcher (`mcpHostModule` -> `sessionOrchestrationModule`)
  const dispatcher: OrchestrationMcpDispatcher = {
    getCapabilities: async (caller, input) => {
      return await sessionOrchestration.sessionBus.getCapabilities(
        toSessionCallerContext(caller),
        input
      )
    },

    delegateTask: async (caller, input) => {
      const cwd = await resolveCallerCwd(caller.callerSessionId, caller.callerRunId)
      return await sessionOrchestration.taskDag.delegateTask(toSessionCallerContext(caller), {
        ...input,
        ...(cwd ? { cwd } : {})
      })
    },

    getTaskStatus: async (_caller, input) => {
      return await sessionOrchestration.taskDag.getTaskStatus(input.taskId)
    },

    cancelTask: async (caller, input) => {
      return await sessionOrchestration.taskDag.cancelTask(toSessionCallerContext(caller), input)
    },

    spawnSession: async (caller, input) => {
      const resolvedCwd =
        input.cwd?.trim() ||
        (input.worktree ? await resolveCallerCwd(caller.callerSessionId, caller.callerRunId) : null)
      const result = await sessionOrchestration.sessionBus.spawnSession(
        toSessionCallerContext(caller),
        {
          ...input,
          ...(resolvedCwd ? { cwd: resolvedCwd } : {})
        }
      )
      rememberSessionCwd(result.sessionId, result.worktreePath ?? resolvedCwd)
      return result
    },

    listSessions: async (caller, input) => {
      return await sessionOrchestration.sessionBus.listSessions(
        toSessionCallerContext(caller),
        input
      )
    },

    listProjects: async (caller) => {
      return await sessionOrchestration.sessionBus.listProjects(toSessionCallerContext(caller))
    },

    searchSessions: async (caller, input) => {
      return await sessionOrchestration.sessionBus.searchSessions(
        toSessionCallerContext(caller),
        input
      )
    },

    readSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.readSession(
        toSessionCallerContext(caller),
        input
      )
    },

    sendSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.sendSession(
        toSessionCallerContext(caller),
        input
      )
    },

    waitSession: async (caller, input, signal) => {
      return await sessionOrchestration.sessionBus.waitSession(
        toSessionCallerContext(caller),
        input,
        signal
      )
    },

    configureSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.configureSession(
        toSessionCallerContext(caller),
        input
      )
    },

    submitOutput: async (caller, input) => {
      return await sessionOrchestration.sessionBus.submitOutput(
        toSessionCallerContext(caller),
        input
      )
    },

    transferSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.transferSession(
        toSessionCallerContext(caller),
        input
      )
    },

    workerAsk: async (caller, input) => {
      return await sessionOrchestration.humanInbox.askQuestion(
        toSessionCallerContext(caller),
        input
      )
    },

    withdrawQuestion: async (caller, input) => {
      return await sessionOrchestration.humanInbox.withdrawInboxQuestion(
        toSessionCallerContext(caller),
        input
      )
    },

    answerQuestion: async (caller, input) => {
      return await sessionOrchestration.humanInbox.answerInboxQuestion(
        toSessionCallerContext(caller),
        input
      )
    },

    readBoard: async (_caller, input) => {
      return await sessionOrchestration.sessionBus.listBoard(input)
    },

    updateBoard: async (caller, input) => {
      return await sessionOrchestration.sessionBus.updateBoard(
        toSessionCallerContext(caller),
        input
      )
    },

    putArtifact: async (caller, input) => {
      let resolvedTaskId = input.taskId?.trim() || undefined
      if (!resolvedTaskId) {
        const activeTasks = await sessionOrchestration.store.listTasks({
          childSessionId: caller.callerSessionId,
          statuses: ['dispatched', 'waiting_human'],
          limit: 1
        })
        resolvedTaskId = activeTasks[0]?.id
      }

      const result = await sessionOrchestration.artifactStore.putArtifact({
        ...input,
        sessionId: caller.callerSessionId,
        ...(resolvedTaskId ? { taskId: resolvedTaskId } : {})
      })

      if (resolvedTaskId) {
        const task = await sessionOrchestration.store.getTask(resolvedTaskId)
        if (task && !isTerminalOrchestrationTaskStatus(task.status)) {
          const nextArtifacts = Array.from(new Set([...task.artifactIds, result.artifact.id]))
          await sessionOrchestration.store.updateTask(resolvedTaskId, {
            artifactIds: nextArtifacts
          })
        }
      }

      return result
    },

    getArtifact: async (_caller, input) => {
      return await sessionOrchestration.artifactStore.readArtifact(input)
    },

    worktreeHandoff: async (caller, input) => {
      const repoRoot = await resolveCallerCwd(caller.callerSessionId, caller.callerRunId)
      const result = await sessionOrchestration.sessionBus.worktreeHandoff(
        toSessionCallerContext(caller),
        {
          ...input,
          ...(repoRoot ? { repoRoot } : {})
        }
      )
      rememberSessionCwd(result.sessionId, result.worktreePath)
      return result
    },

    resolveToolExposureContext: async (caller) => {
      try {
        const [activeTasks, pendingParentQuestions, pendingOwnQuestions] = await Promise.all([
          sessionOrchestration.store.listTasks({
            childSessionId: caller.callerSessionId,
            statuses: ['dispatched', 'waiting_human', 'ready'],
            limit: 1
          }),
          sessionOrchestration.store.listInboxItems({
            kind: 'human_question',
            status: 'pending',
            limit: 25
          }),
          sessionOrchestration.store.listInboxItems({
            sessionId: caller.callerSessionId,
            kind: 'human_question',
            status: 'pending',
            limit: 5
          })
        ])
        const activeTask = activeTasks[0] ?? null
        const hasPendingChildQuestions = pendingParentQuestions.items.some((item) => {
          const payload = item.payload as { target?: unknown }
          return payload?.target === 'parent' && item.sessionId !== caller.callerSessionId
        })
        const includeArtifacts = Boolean(
          activeTask && (activeTask.artifactIds.length > 0 || activeTask.dependsOn.length > 0)
        )
        const session = await sessionOrchestration.store.getSessionRecord(caller.callerSessionId)
        const includeCrossSessionTools = session?.role === 'lead' || session?.role === 'peer'
        // L020: Dynamically expose peer board tools only when >= 2 active tasks exist in the
        // runGroup OR when board cards have already been posted for that scope, keeping the
        // single-task default strictly at 6 core tools.
        const boardScopeId = session?.rootRunGroupId ?? activeTask?.runGroupId ?? null
        let includeBoardTools = false
        if (boardScopeId) {
          const [groupActiveTasks, groupBoardItems] = await Promise.all([
            sessionOrchestration.store.listTasks({
              runGroupId: boardScopeId,
              statuses: ['pending', 'ready', 'dispatched', 'waiting_human'],
              limit: 2
            }),
            sessionOrchestration.store.listBoardItems({ scopeId: boardScopeId })
          ])
          includeBoardTools = groupActiveTasks.length >= 2 || groupBoardItems.length > 0
        }
        return {
          hasOutputSchema: Boolean(activeTask?.outputSchema),
          hasPendingChildQuestions,
          hasPendingOutgoingQuestions: pendingOwnQuestions.items.length > 0,
          includeArtifacts,
          includeAdvancedSessionTools: session?.role === 'lead' || session?.role === 'peer',
          includeCrossSessionTools,
          includeBoardTools
        }
      } catch {
        return {}
      }
    },

    getOrchestrationGuide: () => {
      return sessionOrchestration.getGuideDoc()
    },

    // Extended Orchestration v2 MCP Dispatcher Methods (L001–L026)
    queueSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.queueSession(
        toSessionCallerContext(caller),
        input
      )
    },
    createThreads: async (caller, input) => {
      return await sessionOrchestration.sessionBus.createThreads(
        toSessionCallerContext(caller),
        input
      )
    },
    interruptSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.interruptSession(
        toSessionCallerContext(caller),
        input
      )
    },
    stopWorkflow: async (caller, input) => {
      return await sessionOrchestration.sessionBus.stopWorkflow(
        toSessionCallerContext(caller),
        input
      )
    },
    organizeSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.organizeSession(
        toSessionCallerContext(caller),
        input
      )
    },
    updateSession: async (caller, input) => {
      return await sessionOrchestration.sessionBus.updateSession(
        toSessionCallerContext(caller),
        input
      )
    },
    sendAttachments: async (caller, input) => {
      return await sessionOrchestration.sessionBus.sendAttachments(
        toSessionCallerContext(caller),
        input
      )
    },
    worktreeStatus: async (caller, input) => {
      return await sessionOrchestration.sessionBus.worktreeStatus(
        toSessionCallerContext(caller),
        input
      )
    },
    worktreeList: async (caller, input) => {
      return await sessionOrchestration.sessionBus.worktreeList(
        toSessionCallerContext(caller),
        input
      )
    },
    worktreeMerge: async (caller, input) => {
      return await sessionOrchestration.sessionBus.mergeWorktree(
        toSessionCallerContext(caller),
        input
      )
    },
    upsertSchedule: async (caller, input) => {
      return await sessionOrchestration.scheduler.upsertSchedule(
        toSessionCallerContext(caller),
        input
      )
    },
    listSchedules: async (caller, input) => {
      return await sessionOrchestration.scheduler.listSchedules(
        toSessionCallerContext(caller),
        input
      )
    },
    deleteSchedule: async (caller, input) => {
      return await sessionOrchestration.scheduler.deleteSchedule(
        toSessionCallerContext(caller),
        input
      )
    },
    runScheduleNow: async (caller, input) => {
      return await sessionOrchestration.scheduler.runScheduleNow(
        toSessionCallerContext(caller),
        input
      )
    },
    sendToUser: async (caller, input) => {
      return await sessionOrchestration.sessionBus.sendToUser(toSessionCallerContext(caller), input)
    },
    pendingRequest: async (caller, input) => {
      return await sessionOrchestration.humanInbox.handlePendingRequest(
        toSessionCallerContext(caller),
        input
      )
    },
    readProject: async (caller, input) => {
      return await sessionOrchestration.projectLifecycle.readProject(
        toSessionCallerContext(caller),
        input
      )
    },
    createProject: async (caller, input) => {
      return await sessionOrchestration.projectLifecycle.createProject(
        toSessionCallerContext(caller),
        input
      )
    },
    cloneProject: async (caller, input) => {
      return await sessionOrchestration.projectLifecycle.cloneProject(
        toSessionCallerContext(caller),
        input
      )
    },
    updateProject: async (caller, input) => {
      return await sessionOrchestration.projectLifecycle.updateProject(
        toSessionCallerContext(caller),
        input
      )
    },
    deleteProject: async (caller, input) => {
      return await sessionOrchestration.projectLifecycle.deleteProject(
        toSessionCallerContext(caller),
        input
      )
    },
    readEnvironment: async (caller, input) => {
      return await sessionOrchestration.environmentFederation.readEnvironment(
        toSessionCallerContext(caller),
        input
      )
    },
    listEnvironments: async (caller, input) => {
      return await sessionOrchestration.environmentFederation.listEnvironments(
        toSessionCallerContext(caller),
        input
      )
    },
    linkEnvironment: async (caller, input) => {
      return await sessionOrchestration.environmentFederation.linkEnvironment(
        toSessionCallerContext(caller),
        input
      )
    },
    unlinkEnvironment: async (caller, input) => {
      return await sessionOrchestration.environmentFederation.unlinkEnvironment(
        toSessionCallerContext(caller),
        input
      )
    },
    updateEnvironmentPreferences: async (caller, input) => {
      return await sessionOrchestration.environmentFederation.updateEnvironmentPreferences(
        toSessionCallerContext(caller),
        input
      )
    }
  }

  // 3. Safe active secret redaction provider (never decrypts persisted/locked vault tiers)
  const collectActiveSecrets = (): readonly string[] => {
    const secrets = new Set<string>()
    try {
      const externalMcpToken = mcpHost.getActiveServerConfig()?.token
      if (externalMcpToken) secrets.add(externalMcpToken)
    } catch {
      // Ignore unavailable runtime config during early startup.
    }
    try {
      const gatewayToken = toolGateway.getRuntimeConfig()?.token
      if (gatewayToken) secrets.add(gatewayToken)
    } catch {
      // Ignore unavailable gateway config.
    }
    try {
      for (const token of aiOrchestrator.getActiveOrchestrationTokenSecrets?.() ?? []) {
        if (token) secrets.add(token)
      }
    } catch {
      // Ignore unavailable token list.
    }
    try {
      for (const secret of deps.extraSecrets?.() ?? []) {
        if (typeof secret === 'string' && secret.length > 0) {
          secrets.add(secret)
        }
      }
    } catch {
      // Ignore failed extra secret callback.
    }
    return Array.from(secrets)
  }

  // 4. AI Orchestrator Bridge (auto-inject scoped Orchestrator MCP + async `agent.delegate`)
  const aiBridge: AiOrchestrationBridge = {
    isEnabled: () => sessionOrchestration.isEnabled(),
    collectActiveSecrets,

    resolveSessionScope: async ({ sessionId, runId, fallbackPermissionCeiling }) => {
      const existing = await sessionOrchestration.store.getSessionRecord(sessionId)
      const permissionCeiling: SessionPermissionLevel =
        existing?.permissionCeiling ?? fallbackPermissionCeiling
      const runGroupId = existing?.rootRunGroupId || `rg_${sessionId}`
      const environmentId = existing?.environmentId || 'local'

      let hopDepth = 0
      const activeTasks = await sessionOrchestration.store.listTasks({
        childSessionId: sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      if (activeTasks[0]) {
        hopDepth = activeTasks[0].hopDepth
      }

      return {
        callerSessionId: sessionId,
        callerRunId: runId,
        permissionCeiling,
        hopDepth,
        runGroupId,
        environmentId
      }
    },

    issueSessionEndpoint: async (
      scope: SessionTokenScope
    ): Promise<IssuedOrchestrationSessionEndpoint | null> => {
      if (!mcpHost.isOrchestrationAvailable()) {
        return null
      }
      return await mcpHost.issueOrchestrationSessionToken(scope)
    },

    ...(typeof mcpHost.suspendOrchestrationSessionToken === 'function'
      ? {
          suspendSessionEndpoint: (tokenId: string, expectedRunId?: string) =>
            mcpHost.suspendOrchestrationSessionToken!(tokenId, expectedRunId)
        }
      : {}),

    ...(typeof mcpHost.resumeOrchestrationSessionToken === 'function'
      ? {
          resumeSessionEndpoint: async (tokenId: string, scope: SessionTokenScope) => {
            if (!mcpHost.isOrchestrationAvailable()) return null
            return await mcpHost.resumeOrchestrationSessionToken!(tokenId, scope)
          }
        }
      : {}),

    getDispatcher: () => {
      return sessionOrchestration.isEnabled() ? dispatcher : null
    },

    delegatePlanAsync: async ({
      parentRun,
      plan,
      permissionCeiling
    }): Promise<AiOrchestrationDelegatedNodeResult[] | null> => {
      if (!sessionOrchestration.isEnabled()) return null

      rememberSessionCwd(parentRun.sessionId, parentRun.cwd)
      let parentSession = await sessionOrchestration.store.getSessionRecord(parentRun.sessionId)
      if (!parentSession) {
        const parentKind = resolveCliProfileKind(parentRun.profileId) ?? 'pi-core'
        parentSession = await sessionOrchestration.store.ensureSessionRecord({
          sessionId: parentRun.sessionId,
          title: parentRun.objective.slice(0, 72) || 'Lead Session',
          role: 'lead',
          rootRunGroupId: `rg_${parentRun.sessionId}`,
          executorProfileId: parentRun.profileId,
          executorKind: parentKind,
          permissionCeiling,
          state: 'working'
        })
      }

      const activeParentTasks = await sessionOrchestration.store.listTasks({
        childSessionId: parentRun.sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      const caller: OrchestrationCallerContext = {
        kind: 'session',
        sessionId: parentRun.sessionId,
        runId: parentRun.id,
        runGroupId: parentSession.rootRunGroupId ?? `rg_${parentRun.sessionId}`,
        permissionCeiling: parentSession.permissionCeiling,
        hopDepth: activeParentTasks[0]?.hopDepth ?? 0
      }

      const orderedNodes = topologicallySortDelegationNodes(plan)
      const nodeIdToTaskId = new Map<string, string>()
      const results: AiOrchestrationDelegatedNodeResult[] = []

      for (const node of orderedNodes) {
        const mappedDeps = node.dependsOn
          .map((depNodeId) => nodeIdToTaskId.get(depNodeId))
          .filter((id): id is string => Boolean(id))
        const delegated = await sessionOrchestration.taskDag.delegateTask(caller, {
          objective: node.objective,
          executorProfileId: node.profileId,
          dependsOn: mappedDeps,
          cwd: parentRun.cwd,
          clientRequestId: `${plan.planId}:${node.nodeId}`,
          awaitsParent: true
        })
        nodeIdToTaskId.set(node.nodeId, delegated.taskId)
        results.push({
          nodeId: node.nodeId,
          taskId: delegated.taskId,
          childSessionId: delegated.childSessionId,
          status: delegated.status,
          runId: delegated.task.latestRunId ?? '',
          output: ''
        })
      }

      return results
    }
  }

  // 5. ToolGateway confirmation observer -> mirror `permission_approval` into `HumanInboxService`
  //    Keeping `toolGatewayModule.requestConfirmation` as the single authoritative human gate.
  const confirmationObserver: ToolConfirmationObserver = {
    onConfirmationRequested: (event) => {
      if (disposed || !sessionOrchestration.isEnabled()) return
      const sessionId = event.origin?.conversationId?.trim()
      if (!sessionId) return

      const creationPromise = (async (): Promise<string | null> => {
        try {
          const activeTasks = await sessionOrchestration.store.listTasks({
            childSessionId: sessionId,
            statuses: ['dispatched', 'waiting_human'],
            limit: 1
          })
          const item = await sessionOrchestration.humanInbox.createPermissionApproval({
            sessionId,
            taskId: activeTasks[0]?.id ?? null,
            payload: {
              toolName: event.tool,
              risk: event.risk,
              summary: event.summary,
              confirmationId: event.requestId,
              ...(event.origin?.turnId ? { origin: event.origin.turnId } : {})
            }
          })
          return item.id
        } catch (error) {
          wiringLog.warn('Failed to mirror ToolGateway confirmation into HumanInbox', {
            meta: { requestId: event.requestId, sessionId },
            error: error instanceof Error ? error.message : String(error)
          })
          return null
        }
      })()

      mirroredRequestToInboxId.set(event.requestId, creationPromise)
      const tracked = creationPromise.then(() => undefined)
      inFlightExecutions.add(tracked)
      void tracked.finally(() => {
        inFlightExecutions.delete(tracked)
      })
    },

    onConfirmationSettled: (event) => {
      const pending = mirroredRequestToInboxId.get(event.requestId)
      if (!pending) return
      mirroredRequestToInboxId.delete(event.requestId)
      const settlePromise = (async (): Promise<void> => {
        const inboxItemId = await pending
        if (!inboxItemId || disposed) return

        try {
          if (event.reason === 'timeout') {
            await sessionOrchestration.humanInbox.syncMirroredPermissionSettlement(
              inboxItemId,
              'expired'
            )
          } else if (event.reason === 'cancelled') {
            await sessionOrchestration.humanInbox.syncMirroredPermissionSettlement(
              inboxItemId,
              'withdrawn'
            )
          } else {
            await sessionOrchestration.humanInbox.resolvePermissionApproval(
              createHostHumanCaller(),
              inboxItemId,
              event.decision.approved === true
            )
          }
        } catch (error) {
          wiringLog.warn('Failed to settle mirrored HumanInbox permission approval', {
            meta: { requestId: event.requestId, inboxItemId },
            error: error instanceof Error ? error.message : String(error)
          })
        }
      })()
      inFlightExecutions.add(settlePromise)
      void settlePromise.finally(() => {
        inFlightExecutions.delete(settlePromise)
      })
      return settlePromise
    },

    onConfirmationSurfaceUnavailable: (event) => {
      if (disposed || !sessionOrchestration.isEnabled()) return
      const sessionId = event.origin?.conversationId?.trim()
      if (!sessionId) return

      const surfacePromise = (async (): Promise<void> => {
        try {
          const activeTasks = await sessionOrchestration.store.listTasks({
            childSessionId: sessionId,
            statuses: ['dispatched', 'waiting_human'],
            limit: 1
          })
          const activeTask = activeTasks[0]
          await sessionOrchestration.humanInbox.createPermissionApproval({
            sessionId,
            taskId: activeTask?.id ?? null,
            payload: {
              toolName: event.tool,
              risk: event.risk,
              summary: event.summary,
              ...(event.origin?.turnId ? { origin: event.origin.turnId } : {})
            }
          })
          if (activeTask && activeTask.status === 'dispatched') {
            await sessionOrchestration.taskDag.markTaskWaitingHuman(activeTask.id)
          }
        } catch (error) {
          wiringLog.warn('Failed to mirror surface-unavailable confirmation into HumanInbox', {
            meta: { sessionId },
            error: error instanceof Error ? error.message : String(error)
          })
        }
      })()
      inFlightExecutions.add(surfacePromise)
      void surfacePromise.finally(() => {
        inFlightExecutions.delete(surfacePromise)
      })
      return surfacePromise
    }
  }

  // Bind all cross-module hooks synchronously (zero startup await).
  mcpHost.setSessionOrchestrationEnabledCheck(() => sessionOrchestration.isEnabled())
  mcpHost.setOrchestrationDispatcher(dispatcher)
  sessionOrchestration.setSecretProvider(collectActiveSecrets)
  sessionOrchestration.setExecutionAdapter(adapter)
  sessionOrchestration.humanInbox.setHooks({
    resolveLivePermissionConfirmation: (confirmationId, decision) => {
      if (typeof toolGateway.resolveConfirmation !== 'function') return false
      return toolGateway.resolveConfirmation(confirmationId, decision, { notifyRenderer: true })
    }
  })
  aiOrchestrator.setOrchestrationBridge(aiBridge)
  const disposeConfirmationObserver = toolGateway.registerConfirmationObserver(confirmationObserver)

  const waitForIdle = async (): Promise<void> => {
    while (inFlightExecutions.size > 0) {
      const batch = [...inFlightExecutions]
      await Promise.allSettled(batch)
      // Allow chained reactive wakeups / dependent dispatches spawned by settle handlers to register.
      await Promise.resolve()
      if (inFlightExecutions.size === 0) {
        break
      }
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    disposeConfirmationObserver()
    disposeTaskListener()
    for (const barrier of taskDispatchBarriers.values()) {
      barrier.resolve()
    }
    taskDispatchBarriers.clear()
    activeRunBySession.clear()
    queuedDispatchesBySession.clear()
    sessionCwdBySession.clear()
    worktreePathToRepoRoot.clear()
    mirroredRequestToInboxId.clear()
    aiOrchestrator.setOrchestrationBridge(null)
    sessionOrchestration.humanInbox.setHooks({
      resolveLivePermissionConfirmation: undefined
    })
    mcpHost.setOrchestrationDispatcher(null)
    mcpHost.setSessionOrchestrationEnabledCheck(null)
  }

  return {
    dispatcher,
    adapter,
    waitForIdle,
    dispose
  }
}

/**
 * Lazily imports and binds the production main-process singletons (`mcpHostModule`,
 * `aiCliOrchestrator`, `aiOrchestratorStore`, `toolGatewayModule`, `gitWorktreeManager`,
 * `databaseModule`) without pulling the entire main module graph into unit tests.
 */
export async function wireDefaultSessionOrchestrationRuntime(
  sessionOrchestration: SessionOrchestrationModule
): Promise<WiredSessionOrchestrationRuntime> {
  const [
    { aiCliOrchestrator },
    { aiOrchestratorStore },
    { gitWorktreeManager },
    { databaseModule },
    { mcpHostModule },
    { toolGatewayModule },
    { conversationModule }
  ] = await Promise.all([
    import('../ai/ai-cli-orchestrator'),
    import('../ai/ai-orchestrator-store'),
    import('../ai/worktree'),
    import('../database'),
    import('../mcp-host'),
    import('../tool-gateway'),
    import('../conversation')
  ])

  if (!conversationModule.getWorkspaceRunner()) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorUnavailable,
      'ConversationWorkspaceRunner is not initialized yet'
    )
  }

  const runtime = wireSessionOrchestrationRuntime({
    sessionOrchestration,
    mcpHost: mcpHostModule,
    aiOrchestrator: aiCliOrchestrator,
    toolGateway: toolGatewayModule,
    worktreeManager: gitWorktreeManager,
    workspaceRunner: () => conversationModule.getWorkspaceRunner(),
    requireWorkspaceRunner: true,
    getDb: () => {
      try {
        return databaseModule.getDb()
      } catch {
        return null
      }
    },
    isLocalCliProfileAvailable: (profileId) =>
      aiOrchestratorStore.isLocalCliProfileAvailable(profileId)
  })

  // Reconcile any interrupted tasks, orphaned approvals, and budget counters off the critical
  // startup path once DB and modules are live, and lazily register all 4 integrated domain
  // MCP + UnifiedToolCatalog packs without blocking startup.
  let disposeDomainRuntimes: (() => void) | null = null
  let defaultRuntimeDisposed = false
  const reconcileTimer = setImmediate(() => {
    if (defaultRuntimeDisposed) return
    void import('./domain-runtime-wiring')
      .then(({ wireProductionDomainToolRuntimes }) => {
        if (defaultRuntimeDisposed) return
        const wiredDomains = wireProductionDomainToolRuntimes()
        if (defaultRuntimeDisposed) {
          wiredDomains.dispose()
          return
        }
        disposeDomainRuntimes = wiredDomains.dispose
      })
      .catch((error) => {
        wiringLog.warn('Domain MCP/catalog runtime wiring failed', {
          error: error instanceof Error ? error.message : String(error)
        })
      })

    void sessionOrchestration
      .reconcileOnStartup({
        getRunRecord: (runId) => aiOrchestratorStore.getOrchestratorRun(runId),
        isLiveConfirmation: (confirmationId) =>
          toolGatewayModule.hasPendingConfirmation(confirmationId),
        reapOrphanWorktrees: async (opts) => {
          const reaped = await gitWorktreeManager.reapOrphans(opts)
          return {
            removedPaths: reaped.reapedIds,
            preservedDirtyPaths: reaped.skippedDirtyIds
          }
        }
      })
      .catch((error) => {
        wiringLog.warn('Session orchestration startup reconciliation failed', {
          error: error instanceof Error ? error.message : String(error)
        })
      })
  })

  return {
    ...runtime,
    dispose: () => {
      defaultRuntimeDisposed = true
      clearImmediate(reconcileTimer)
      disposeDomainRuntimes?.()
      disposeDomainRuntimes = null
      runtime.dispose()
    }
  }
}
