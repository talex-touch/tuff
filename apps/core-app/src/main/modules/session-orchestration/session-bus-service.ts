import type { IntelligenceInvokeOptions } from '@talex-touch/tuff-intelligence'
import type { AiRuntimeProviderId } from '@talex-touch/utils/types/ai-orchestrator'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  clampPermissionCeiling,
  comparePermissionLevel,
  isSessionPermissionLevel,
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_RESOURCE_LIMITS,
  SESSION_PERMISSION_LEVELS,
  SessionOrchestrationErrorCode,
  type OrchestrationAttachmentRef,
  type OrchestrationBoardItem,
  type OrchestrationConfigureSessionRequest,
  type OrchestrationConfigureSessionResult,
  type OrchestrationBoardUpdatedPayload,
  type OrchestrationCapabilitiesSnapshot,
  type OrchestrationCreateThreadsRequest,
  type OrchestrationCreateThreadsResult,
  type OrchestrationExecutorCapability,
  type OrchestrationGetCapabilitiesRequest,
  type OrchestrationGetWorktreeDiffRequest,
  type OrchestrationGetWorktreeDiffResult,
  type OrchestrationInterruptSessionRequest,
  type OrchestrationInterruptSessionResult,
  type OrchestrationListBoardRequest,
  type OrchestrationListBoardResult,
  type OrchestrationListSessionsRequest,
  type OrchestrationListSessionsResult,
  type OrchestrationListProjectsResult,
  type OrchestrationMultiRepoWorktreeDiffResult,
  type OrchestrationOrganizeSessionRequest,
  type OrchestrationOrganizeSessionResult,
  type OrchestrationProjectConfigRecord,
  type OrchestrationProjectScript,
  type OrchestrationQueueItemView,
  type OrchestrationQueueRequest,
  type OrchestrationQueueResult,
  type OrchestrationReadSessionRequest,
  type OrchestrationReadSessionResult,
  type OrchestrationReclaimFromTerminalRequest,
  type OrchestrationReclaimFromTerminalResult,
  type OrchestrationSearchSessionsResult,
  type OrchestrationSearchSessionsRequest,
  type OrchestrationScheduleCreateRequest,
  type OrchestrationScheduleCreateResult,
  type OrchestrationSendAttachmentsRequest,
  type OrchestrationSendAttachmentsResult,
  type OrchestrationSendMode,
  type OrchestrationSendSessionRequest,
  type OrchestrationSendSessionResult,
  type OrchestrationSendToUserRequest,
  type OrchestrationSendToUserResult,
  type OrchestrationSessionRole,
  type OrchestrationSessionState,
  type OrchestrationSessionSummary,
  type OrchestrationSessionUpdatedPayload,
  type OrchestrationSpawnSessionRequest,
  type OrchestrationSpawnSessionResult,
  type OrchestrationStopWorkflowRequest,
  type OrchestrationStopWorkflowResult,
  type OrchestrationSubmitOutputRequest,
  type OrchestrationSubmitOutputResult,
  type OrchestrationTransferSessionRequest,
  type OrchestrationTransferSessionResult,
  type OrchestrationUpdateSessionRequest,
  type OrchestrationUpdateSessionResult,
  type OrchestrationUserMessagePayload,
  type OrchestrationWaitSessionRequest,
  type OrchestrationWaitSessionResult,
  type OrchestrationUpdateBoardRequest,
  type OrchestrationUpdateBoardResult,
  type OrchestrationUpstreamTaskResult,
  type OrchestrationWorkspaceStrategy,
  type OrchestrationWorktreeChangedFile,
  type OrchestrationWorktreeDiffSummary,
  type OrchestrationWorktreeHandoffRequest,
  type OrchestrationWorktreeHandoffResult,
  type OrchestrationWorktreeListRequest,
  type OrchestrationWorktreeListResult,
  type OrchestrationWorktreeMergeRequest,
  type OrchestrationWorktreeMergeResult,
  type OrchestrationWorktreeRevertRequest,
  type OrchestrationWorktreeRevertResult,
  type OrchestrationWorktreeSpec,
  type OrchestrationWorktreeStatusRequest,
  type OrchestrationWorktreeStatusResult,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import {
  CLI_DRIVER_REGISTRY,
  resolveCliProfileKind,
  resolveCliRuntimeProviderForKind,
  resolveCliRuntimeProviderForProfile
} from '../ai/cli-runtime/driver-resolver'
import { markSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import {
  type GitWorktreeManager,
  gitWorktreeManager,
  isGitWorktreeError,
  type MergeWorktreeBackResult,
  type RunWorktreeSetupResult
} from '../ai/worktree'
import type { OrchestrationBudgetGuard } from './budget-guard'
import {
  redactOrchestrationText,
  redactOrchestrationValue,
  SessionOrchestrationError,
  sliceBoundedUtf16,
  systemOrchestrationClock,
  validateJsonSchema,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from './errors'
import type { HumanInboxService } from './human-inbox-service'
import { MultiRepoWorktreeCoordinator, resolveTargetMultiRepoList } from './multi-repo-worktree'
import { ORCHESTRATION_GUIDE_SUMMARY } from './orchestration-skill-doc'
import type {
  SessionOrchestrationStore,
  StoredOrchestrationSession,
  UpdateOrchestrationSessionPatch
} from './session-orchestration-store'

export const DEFAULT_PI_EXECUTOR_PROFILE_ID = 'default-pi'

export interface SessionExecutorDescriptor extends OrchestrationExecutorCapability {}

export interface SessionDispatchRequest {
  sessionId: string
  taskId?: string | null
  /** Optional pre-allocated authoritative run ID shared across task, run, and worktree lease. */
  runId?: string | null
  runGroupId: string
  /** Explicit scheduler profile ID — NEVER inferred from model name. */
  executorProfileId: string
  /** Main-only Symbol authority options attached via `markSchedulerProfileAuthority`. */
  invokeOptions: IntelligenceInvokeOptions
  model?: string | null
  prompt: string
  mode: OrchestrationSendMode
  permissionCeiling: SessionPermissionLevel
  cwd?: string | null
  worktreeId?: string | null
  worktreePath?: string | null
  upstreamTasks?: OrchestrationUpstreamTaskResult[]
  outputSchema?: Record<string, unknown> | null
  freshContext?: boolean
  attachments?: OrchestrationAttachmentRef[]
  interactionMode?: 'default' | 'plan'
  providerOptions?: Record<string, unknown>
  providerInstanceId?: string | null
  hopDepth: number
  /** Discriminates normal sends vs reactive wakeup / human answer continuations. */
  dispatchKind?: 'initial' | 'send' | 'task' | 'continuation_wakeup' | 'human_answer'
}

export interface SessionDispatchResult {
  accepted: boolean
  mode: OrchestrationSendMode
  runId?: string | null
  queueId?: string | null
}

export interface SessionWorktreeAcquisition {
  worktreeId: string
  worktreePath: string
  branch: string
  startedFromOrigin?: boolean
}

export interface SessionScheduleRecord {
  scheduleId: string
  targetSessionId: string
  memo: string
  runAt: number | null
  cron: string | null
  nextRunAt: number | null
  createdAt: number
}

/**
 * Pluggable L3 execution boundary injected into `SessionBusService`.
 *
 * Keeps unit tests 100% hermetic while allowing PR 2C wiring to bind live
 * `PiAgentRuntimeHost` / `CliAgentRuntimeHost` / `AiCliOrchestrator` / `mcp-host` token hooks
 * without touching control-plane logic.
 */
export interface SessionExecutionAdapter {
  listExecutors: (environmentId?: string) => Promise<SessionExecutorDescriptor[]>
  dispatchSession: (request: SessionDispatchRequest) => Promise<SessionDispatchResult>
  cancelRun?: (runId: string, reason?: string) => Promise<boolean>
  /** Optional liveness check used by startup crash reconciliation and scoped session waits. */
  isRunActive?: (runId: string, sessionId?: string) => boolean
  hasQueuedSessionInput?: (sessionId: string) => boolean | Promise<boolean>
  getLatestAssistantSummary?: (sessionId: string) => Promise<string | null>
  readSessionContent?: (sessionId: string, view: 'messages' | 'activity') => Promise<string>
  acquireWorktree?: (options: {
    sessionId: string
    runId?: string
    repoRoot: string
    baseRef?: string
    slug?: string
    startFromOrigin?: boolean
    failIfOriginUnavailable?: boolean
  }) => Promise<SessionWorktreeAcquisition>
  attachExistingWorktree?: (options: {
    sessionId: string
    runId?: string
    repoRoot: string
    worktreePath: string
  }) => Promise<SessionWorktreeAcquisition>
  inspectWorktreeStatus?: (worktreeId: string) => Promise<{
    worktreeId: string
    worktreePath: string
    branch: string | null
    projectRoot: string | null
    dirty: boolean
    ahead: number
    behind: number
  } | null>
  listWorktreesAndBranches?: (
    repoRoot: string,
    options?: {
      query?: string
      refKind?: 'all' | 'local' | 'remote'
      includeMatchingRemoteRefs?: boolean
      cursor?: string
      limit?: number
      ownerByWorktreeId?: ReadonlyMap<string, string>
    }
  ) => Promise<OrchestrationWorktreeListResult>
  runWorktreeSetupScripts?: (
    worktreePath: string,
    scripts: readonly OrchestrationProjectScript[]
  ) => Promise<RunWorktreeSetupResult>
  mergeWorktreeBack?: (options: {
    worktreeId: string
    targetBranch?: string
    strategy: 'ff-only' | 'squash' | 'merge' | 'cherry-pick'
    dryRun?: boolean
    cleanupWorktree?: boolean
  }) => Promise<MergeWorktreeBackResult>
  revertWorktreeMerge?: (
    repoRoot: string,
    preMergeHead: string
  ) => Promise<OrchestrationWorktreeRevertResult>
  getProjectConfig?: (projectId: string) => Promise<OrchestrationProjectConfigRecord | null>
  getDefaultStartFromOrigin?: (environmentId?: string) => Promise<boolean>
  releaseWorktreeIfClean?: (worktreeId: string) => Promise<{ removed: boolean; dirty: boolean }>
  getWorktreeInfo?: (
    worktreeId: string
  ) => Promise<{ branch: string | null; path: string | null } | null>
  getWorktreeDiff?: (
    worktreeId: string,
    options?: { maxBytes?: number }
  ) => Promise<{
    worktreeId: string
    branch: string
    dirty: boolean
    changedFiles: OrchestrationWorktreeChangedFile[]
    patch: string
    truncated: boolean
    byteLength: number
  }>
  revokeSessionToken?: (sessionId: string) => Promise<void> | void
  createSchedule?: (
    request: OrchestrationScheduleCreateRequest
  ) => Promise<OrchestrationScheduleCreateResult>
  listQueuedInputs?: (sessionId: string) => Promise<
    Array<{
      id: string
      text: string
      priority: number | null
      createdAt: number
      position: number
    }>
  >
  editQueuedInput?: (sessionId: string, queuedRunId: string, text: string) => Promise<boolean>
  cancelQueuedInput?: (sessionId: string, queuedRunId: string) => Promise<boolean>
  reorderQueuedInput?: (
    sessionId: string,
    queuedRunId: string,
    beforeRunId: string | null
  ) => Promise<boolean>
  promoteQueuedToSteer?: (
    sessionId: string,
    queuedRunId: string,
    targetRunId?: string
  ) => Promise<{ runId: string; queueId: string }>
  interruptSession?: (sessionId: string, runId: string, reason?: string) => Promise<boolean>
  stopWorkflow?: (sessionId: string, subagentId: string) => Promise<boolean>
  configureLiveSession?: (options: {
    sessionId: string
    interactionMode?: 'default' | 'plan'
    providerOptions?: Record<string, unknown>
    providerInstanceId?: string | null
    permissionCeiling: SessionPermissionLevel
  }) => Promise<void>
  reclaimFromTerminal?: (options: { sessionId: string; kind: string; force?: boolean }) => Promise<{
    reclaimed: boolean
    importedMessages: number
    syncedThroughMessageSeq: number | null
  }>
  generateTitle?: (sessionId: string, seedMessages: readonly string[]) => Promise<string | null>
  cloneAttachmentsToSession?: (
    targetSessionId: string,
    attachments: readonly OrchestrationAttachmentRef[]
  ) => Promise<OrchestrationAttachmentRef[]>
  supportsImageAttachments?: (executorProfileId: string) => boolean
}

export interface SessionBusHooks {
  onSessionUpdated?: (payload: OrchestrationSessionUpdatedPayload) => void
  onBoardUpdated?: (payload: OrchestrationBoardUpdatedPayload) => void
  onUserMessage?: (payload: OrchestrationUserMessagePayload) => void
}

export interface SessionBusServiceOptions {
  store: SessionOrchestrationStore
  budgetGuard: OrchestrationBudgetGuard
  humanInbox: HumanInboxService
  adapter?: SessionExecutionAdapter
  isEnabled?: () => boolean
  getDefaultLeadExecutorProfileId?: () => string
  storeArtifact?: (input: {
    sessionId: string
    taskId?: string | null
    kind: 'diff' | 'report' | 'log' | 'json' | 'markdown' | 'text'
    title: string
    content: string
  }) => Promise<{ artifact: { id: string } }>
  clock?: OrchestrationClock
  getSecrets?: () => readonly string[]
  hooks?: SessionBusHooks
  /** Optional upper bound on scoped candidates inspected per `searchSessions` call (default 2000). */
  maxSearchCandidateScan?: number
  /** Optional managed base directory for `scratch: true` workspaces. */
  scratchBaseDir?: string
  /** Optional GitWorktreeManager instance override (defaults to singleton `gitWorktreeManager`). */
  worktreeManager?: GitWorktreeManager
}

const MAX_QUEUE_READ_CHARS = 16_000
const MAX_ATTACHMENT_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENT_FILE_BYTES = 50 * 1024 * 1024
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/pdf',
  'text/csv',
  'application/octet-stream'
])

const VALID_SEND_MODES: ReadonlySet<string> = new Set(['auto', 'queue', 'steer', 'restart'])
const MAX_IDEMPOTENCY_CACHE_ENTRIES = 1024
const MAX_LIST_SESSION_SNAPSHOTS = 64
const LIST_SESSION_SNAPSHOT_TTL_MS = 5 * 60 * 1000
const DEFAULT_MAX_SEARCH_CANDIDATE_SCAN = 2000

function runtimeProviderForCliProfile(profileId: string): AiRuntimeProviderId {
  if (profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID) return 'pi-core'
  return resolveCliRuntimeProviderForProfile(profileId)
}

function executorKindForProfile(profileId: string): string {
  if (profileId === DEFAULT_PI_EXECUTOR_PROFILE_ID) return 'pi-core'
  const kind = resolveCliProfileKind(profileId)
  return kind ?? profileId
}

export function buildBuiltinExecutorDescriptors(
  environmentId = 'local'
): SessionExecutorDescriptor[] {
  const piDescriptor: SessionExecutorDescriptor = {
    profileId: DEFAULT_PI_EXECUTOR_PROFILE_ID,
    label: 'Tuff Pi (Built-in)',
    executorKind: 'pi-core',
    runtimeProvider: 'pi-core',
    available: true,
    models: [],
    supportsWorktree: true,
    supportsSteer: true,
    environmentId
  }

  const cliDescriptors: SessionExecutorDescriptor[] = Object.values(CLI_DRIVER_REGISTRY).map(
    (entry) => {
      const runtimeProvider: AiRuntimeProviderId = resolveCliRuntimeProviderForKind(entry.kind)
      return {
        profileId: entry.profileId,
        label: entry.displayName,
        executorKind: entry.kind,
        runtimeProvider,
        available: true,
        models: Object.values(entry.defaultModelByProtocol).filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        ),
        supportsWorktree: true,
        // Per Phase 1C (`claude-stream-client.ts` = false, `acp-client.ts` defaults false until
        // negotiated `_meta.steering.supported === true`), only `codex` app-server defaults true
        // among external CLIs; other CLIs stay false until live probing confirms steering.
        supportsSteer: entry.kind === 'codex',
        environmentId
      }
    }
  )

  return [piDescriptor, ...cliDescriptors]
}

/**
 * Fail-closed production sentinel adapter installed before `wireDefaultSessionOrchestrationRuntime`
 * completes (or after a wiring failure). Never pretends a dispatch or cancellation succeeded.
 */
export function createUnwiredSessionExecutionAdapter(
  reason = 'ORCHESTRATION_RUNTIME_NOT_READY: Session orchestration runtime has not finished wiring'
): SessionExecutionAdapter {
  return {
    async listExecutors(environmentId = 'local') {
      if (environmentId !== 'local') return []
      return buildBuiltinExecutorDescriptors(environmentId).map((descriptor) => ({
        ...descriptor,
        available: false,
        readinessStage: 'unavailable' as const,
        unavailableReason: reason
      }))
    },
    async dispatchSession() {
      throw new SessionOrchestrationError(SessionOrchestrationErrorCode.Disabled, reason)
    },
    async cancelRun() {
      return false
    }
  }
}

/**
 * Hermetic test-only fallback execution adapter wired to `CLI_DRIVER_REGISTRY` and `gitWorktreeManager`.
 * Production (`SessionOrchestrationModule({ autoWire: true })`) NEVER installs this adapter; it starts
 * fail-closed with {@link createUnwiredSessionExecutionAdapter} until live wiring binds.
 */
export function createDefaultSessionExecutionAdapter(
  store: SessionOrchestrationStore
): SessionExecutionAdapter {
  const queueStore = new Map<
    string,
    Array<{ id: string; text: string; priority: number | null; createdAt: number }>
  >()
  const activeRuns = new Map<string, string>()

  return {
    async listExecutors(environmentId = 'local') {
      return buildBuiltinExecutorDescriptors(environmentId)
    },
    async dispatchSession(request) {
      if (request.mode === 'queue') {
        const queueId = `queue_${randomUUID()}`
        const list = queueStore.get(request.sessionId) ?? []
        list.push({
          id: queueId,
          text: request.prompt,
          priority: null,
          createdAt: Date.now()
        })
        queueStore.set(request.sessionId, list)
        return {
          accepted: true,
          mode: 'queue',
          runId: activeRuns.get(request.sessionId) ?? null,
          queueId
        }
      }
      await store.appendConversationMessage(request.sessionId, {
        role: 'user',
        content: request.prompt,
        status: 'complete',
        meta: {
          orchestrationDispatchKind: request.dispatchKind ?? 'send',
          executorProfileId: request.executorProfileId,
          runGroupId: request.runGroupId,
          ...(request.taskId ? { taskId: request.taskId } : {}),
          ...(request.attachments?.length ? { attachments: request.attachments } : {})
        }
      })
      const runId = request.runId?.trim() || `run_${randomUUID()}`
      activeRuns.set(request.sessionId, runId)
      return {
        accepted: true,
        mode: request.mode,
        runId,
        queueId: null
      }
    },
    async cancelRun(runId) {
      for (const [sid, active] of activeRuns.entries()) {
        if (active === runId) activeRuns.delete(sid)
      }
      return true
    },
    async interruptSession(sessionId, runId) {
      const current = activeRuns.get(sessionId)
      if (current && current !== runId) return false
      activeRuns.delete(sessionId)
      return true
    },
    async hasQueuedSessionInput(sessionId) {
      return (queueStore.get(sessionId)?.length ?? 0) > 0
    },
    async listQueuedInputs(sessionId) {
      return (queueStore.get(sessionId) ?? []).map((item, position) => ({
        ...item,
        position
      }))
    },
    async editQueuedInput(sessionId, queuedRunId, text) {
      const list = queueStore.get(sessionId)
      const item = list?.find((entry) => entry.id === queuedRunId)
      if (!item) return false
      item.text = text
      return true
    },
    async cancelQueuedInput(sessionId, queuedRunId) {
      const list = queueStore.get(sessionId)
      if (!list) return false
      const idx = list.findIndex((entry) => entry.id === queuedRunId)
      if (idx === -1) return false
      list.splice(idx, 1)
      return true
    },
    async reorderQueuedInput(sessionId, queuedRunId, beforeRunId) {
      const list = queueStore.get(sessionId)
      if (!list) return false
      const fromIdx = list.findIndex((entry) => entry.id === queuedRunId)
      if (fromIdx === -1) return false
      if (beforeRunId === queuedRunId) return true
      if (beforeRunId !== null && !list.some((entry) => entry.id === beforeRunId)) return false
      const [moved] = list.splice(fromIdx, 1)
      if (!moved) return false
      if (beforeRunId === null) {
        list.push(moved)
      } else {
        const targetIdx = list.findIndex((entry) => entry.id === beforeRunId)
        list.splice(targetIdx === -1 ? list.length : targetIdx, 0, moved)
      }
      return true
    },
    async promoteQueuedToSteer(sessionId, queuedRunId, targetRunId) {
      const activeRunId = activeRuns.get(sessionId)
      if (!activeRunId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Session '${sessionId}' has no active run to steer`
        )
      }
      if (targetRunId && targetRunId !== activeRunId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `targetRunId '${targetRunId}' does not match active run '${activeRunId}'`
        )
      }
      const list = queueStore.get(sessionId)
      const idx = list?.findIndex((entry) => entry.id === queuedRunId) ?? -1
      if (!list || idx === -1) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.QueueItemAlreadyDispatched,
          `Queued item '${queuedRunId}' is no longer pending in queue`
        )
      }
      const [item] = list.splice(idx, 1)
      await store.appendConversationMessage(sessionId, {
        role: 'user',
        content: item!.text,
        status: 'complete',
        meta: { orchestrationSteerFromQueueId: queuedRunId, runId: activeRunId }
      })
      return { runId: activeRunId, queueId: queuedRunId }
    },
    supportsImageAttachments(executorProfileId) {
      return (
        executorProfileId === DEFAULT_PI_EXECUTOR_PROFILE_ID ||
        executorProfileId === 'profile:cli:claude'
      )
    },
    async acquireWorktree(options) {
      try {
        const lease = await gitWorktreeManager.acquireWorktree({
          runId: options.runId ?? `orch_${randomUUID()}`,
          conversationId: options.sessionId,
          repoRoot: options.repoRoot,
          ...(options.baseRef ? { baseRef: options.baseRef } : {}),
          ...(options.slug ? { branchPrefix: `tuff/${options.slug}` } : {}),
          ...(options.startFromOrigin !== undefined
            ? { startFromOrigin: options.startFromOrigin }
            : {}),
          ...(options.failIfOriginUnavailable !== undefined
            ? { failIfOriginUnavailable: options.failIfOriginUnavailable }
            : {})
        })
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef,
          ...(lease.startedFromOrigin !== undefined
            ? { startedFromOrigin: lease.startedFromOrigin }
            : {})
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
    async attachExistingWorktree(options) {
      try {
        const lease = await gitWorktreeManager.attachExistingWorktree({
          runId: options.runId ?? `orch_${randomUUID()}`,
          conversationId: options.sessionId,
          repoRoot: options.repoRoot,
          worktreePath: options.worktreePath
        })
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef,
          startedFromOrigin: false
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
    async inspectWorktreeStatus(worktreeId) {
      try {
        const lease = gitWorktreeManager.getLease(worktreeId)
        const status = await gitWorktreeManager.inspectWorktree(worktreeId)
        return {
          worktreeId: status.worktreeId,
          worktreePath: status.worktreePath,
          branch: status.branchName,
          projectRoot: lease?.repoRoot ?? null,
          dirty: status.dirty,
          ahead: status.ahead,
          behind: status.behind
        }
      } catch {
        return null
      }
    },
    async listWorktreesAndBranches(repoRoot, options) {
      return await gitWorktreeManager.listWorkspaceBranchesAndWorktrees(repoRoot, options)
    },
    async runWorktreeSetupScripts(worktreePath, scripts) {
      return await gitWorktreeManager.runWorktreeSetupScripts(worktreePath, scripts)
    },
    async mergeWorktreeBack(options) {
      return await gitWorktreeManager.mergeWorktreeBack(options)
    },
    async revertWorktreeMerge(repoRoot, preMergeHead) {
      return await gitWorktreeManager.revertWorktreeMerge(repoRoot, preMergeHead)
    },
    async releaseWorktreeIfClean(worktreeId) {
      try {
        const status = await gitWorktreeManager.inspectWorktree(worktreeId)
        if (status.dirty) {
          return { removed: false, dirty: true }
        }
        const result = await gitWorktreeManager.releaseWorktree(worktreeId, { force: false })
        return { removed: result.removed, dirty: false }
      } catch (error) {
        if (isGitWorktreeError(error) && error.code === 'WORKTREE_DIRTY') {
          return { removed: false, dirty: true }
        }
        return { removed: false, dirty: false }
      }
    },
    async getWorktreeInfo(worktreeId) {
      const lease = gitWorktreeManager.getLease(worktreeId)
      if (!lease) return null
      return {
        branch: lease.branchName ?? lease.baseRef,
        path: lease.worktreePath
      }
    }
  }
}

/**
 * Enforces `AGENTS.md` scheduler-decides-executor invariant:
 * - Only explicit registered scheduler profile IDs (`default-pi` or `profile:cli:<kind>` or an
 *   explicitly declared descriptor in `availableExecutors`) are accepted.
 * - Never infers a third-party CLI from model names or provider strings.
 */
export function validateExplicitExecutorProfile(
  executorProfileId: unknown,
  availableExecutors?: readonly SessionExecutorDescriptor[]
): {
  profileId: string
  executorKind: string
  runtimeProvider: AiRuntimeProviderId
  descriptor: SessionExecutorDescriptor | null
} {
  if (typeof executorProfileId !== 'string' || !executorProfileId.trim()) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorProfileInvalid,
      'Explicit executorProfileId is required (e.g. default-pi or profile:cli:claude); executor is never inferred from model name'
    )
  }

  const normalized = executorProfileId.trim()
  const matchedDescriptor =
    availableExecutors?.find((entry) => entry.profileId === normalized) ?? null

  const isBuiltinPi = normalized === DEFAULT_PI_EXECUTOR_PROFILE_ID
  const cliKind = resolveCliProfileKind(normalized)

  if (!isBuiltinPi && !cliKind && !matchedDescriptor) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorProfileInvalid,
      `Unknown or unauthorized executorProfileId '${normalized}'. Must be '${DEFAULT_PI_EXECUTOR_PROFILE_ID}' or a registered 'profile:cli:<kind>' scheduler profile.`
    )
  }

  if (matchedDescriptor && !matchedDescriptor.available) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ExecutorUnavailable,
      matchedDescriptor.unavailableReason || `Executor '${normalized}' is currently unavailable`
    )
  }

  return {
    profileId: normalized,
    executorKind: matchedDescriptor?.executorKind ?? executorKindForProfile(normalized),
    runtimeProvider: matchedDescriptor?.runtimeProvider ?? runtimeProviderForCliProfile(normalized),
    descriptor: matchedDescriptor
  }
}

/**
 * Enforces strict monotonic permission ceiling (`read-only < review < workspace-write < full`).
 * Fail-closed with `PERMISSION_ESCALATION_FORBIDDEN` whenever `requested > callerCeiling`.
 */
const PRIVILEGED_PROVIDER_OPTION_KEYS = new Set([
  'dangerouslyskippermissions',
  'dangerously_skip_permissions',
  'skippermissions',
  'bypasspermissions',
  'unsafe',
  'sandboxmode',
  'sandbox_mode',
  'approvalpolicy',
  'approval_policy',
  'permissionmode',
  'permission_mode'
])

/**
 * Prevents `providerOptions` from bypassing a session's monotonic `permissionCeiling` (L012).
 */
export function assertProviderOptionsWithinCeiling(
  providerOptions: Record<string, unknown>,
  permissionCeiling: SessionPermissionLevel
): void {
  for (const [rawKey, value] of Object.entries(providerOptions)) {
    const key = rawKey.trim().toLowerCase()
    if (!PRIVILEGED_PROVIDER_OPTION_KEYS.has(key)) continue
    if (permissionCeiling === 'full') continue
    if (
      key.includes('dangerously') ||
      key.includes('skip') ||
      key.includes('bypass') ||
      key === 'unsafe'
    ) {
      if (value === true || String(value).toLowerCase() === 'true') {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.PermissionEscalationForbidden,
          `providerOptions.${rawKey} cannot bypass permissionCeiling '${permissionCeiling}'`
        )
      }
    }
    if (key.includes('permission') || key.includes('sandbox') || key.includes('approval')) {
      const normalized = String(value ?? '')
        .trim()
        .toLowerCase()
      if (
        normalized === 'full' ||
        normalized === 'danger-full-access' ||
        normalized === 'never' ||
        normalized === 'bypass' ||
        normalized === 'dontask' ||
        (normalized === 'workspace-write' &&
          comparePermissionLevel('workspace-write', permissionCeiling) > 0)
      ) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.PermissionEscalationForbidden,
          `providerOptions.${rawKey}='${String(value)}' exceeds permissionCeiling '${permissionCeiling}'`
        )
      }
    }
  }
}

export function assertMonotonicPermissionCeiling(
  requested: SessionPermissionLevel,
  callerCeiling: SessionPermissionLevel,
  contextLabel = 'target'
): void {
  if (comparePermissionLevel(requested, callerCeiling) > 0) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.PermissionEscalationForbidden,
      `Permission escalation forbidden: ${contextLabel} permission '${requested}' exceeds caller ceiling '${callerCeiling}'`,
      { requested, callerCeiling }
    )
  }
}

function isValidCronField(expression: string, min: number, max: number): boolean {
  const parts = expression.split(',')
  if (parts.length === 0) return false
  return parts.every((part) => {
    const trimmed = part.trim()
    if (!trimmed) return false
    const segments = trimmed.split('/')
    if (segments.length > 2) return false
    const [rangeExpression, stepExpression] = segments
    if (stepExpression !== undefined) {
      if (!/^\d+$/.test(stepExpression)) return false
      const step = Number.parseInt(stepExpression, 10)
      if (step <= 0) return false
    }
    if (rangeExpression === '*') return true
    const rangeMatch = /^(\d+)(?:-(\d+))?$/.exec(rangeExpression || '')
    if (!rangeMatch) return false
    const start = Number.parseInt(rangeMatch[1]!, 10)
    const end = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : start
    return start >= min && end <= max && start <= end
  })
}

function matchesCronField(value: number, expression: string, min: number, max: number): boolean {
  return expression.split(',').some((part) => {
    const trimmed = part.trim()
    if (!trimmed) return false
    const [rangeExpression, stepExpression] = trimmed.split('/')
    const step = stepExpression ? Number.parseInt(stepExpression, 10) : 1
    if (!Number.isFinite(step) || step <= 0) return false
    let start = min
    let end = max
    if (rangeExpression !== '*') {
      const [startExpr, endExpr] = rangeExpression!.split('-')
      start = Number.parseInt(startExpr!, 10)
      end = endExpr ? Number.parseInt(endExpr, 10) : start
    }
    return value >= start && value <= end && (value - start) % step === 0
  })
}

function validateAndComputeNextCronRun(cron: string, fromMs: number): number | null {
  const fields = cron.trim().split(/\s+/)
  if (
    fields.length !== 5 ||
    !isValidCronField(fields[0]!, 0, 59) ||
    !isValidCronField(fields[1]!, 0, 23) ||
    !isValidCronField(fields[2]!, 1, 31) ||
    !isValidCronField(fields[3]!, 1, 12) ||
    !isValidCronField(fields[4]!, 0, 7)
  ) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Invalid 5-field cron expression '${cron}'`
    )
  }

  // Search up to 366 days ahead in 1-minute increments (bounded loop).
  const startMinute = Math.floor(fromMs / 60_000) * 60_000 + 60_000
  const maxSteps = 366 * 24 * 60
  for (let step = 0; step < maxSteps; step += 1) {
    const candidateMs = startMinute + step * 60_000
    const date = new Date(candidateMs)
    const dow = date.getUTCDay()
    if (
      matchesCronField(date.getUTCMinutes(), fields[0]!, 0, 59) &&
      matchesCronField(date.getUTCHours(), fields[1]!, 0, 23) &&
      matchesCronField(date.getUTCDate(), fields[2]!, 1, 31) &&
      matchesCronField(date.getUTCMonth() + 1, fields[3]!, 1, 12) &&
      (matchesCronField(dow, fields[4]!, 0, 7) ||
        (dow === 0 && matchesCronField(7, fields[4]!, 0, 7)))
    ) {
      return candidateMs
    }
  }
  return null
}

interface ResolvedWorkspaceStrategy {
  type: 'root' | 'existing_worktree' | 'worktree'
  baseRef?: string
  slug?: string
  worktreePath?: string
  startFromOrigin?: boolean
  runSetupScript: boolean
  repositories?: string[]
}

function resolveWorkspaceStrategy(
  spec: OrchestrationWorktreeSpec | undefined,
  strategy: OrchestrationWorkspaceStrategy | undefined
): ResolvedWorkspaceStrategy {
  if (strategy) {
    return {
      type: strategy.type,
      ...(strategy.baseRef?.trim() ? { baseRef: strategy.baseRef.trim() } : {}),
      ...(strategy.branch?.trim() ? { slug: strategy.branch.trim() } : {}),
      ...(strategy.worktreePath?.trim() ? { worktreePath: strategy.worktreePath.trim() } : {}),
      ...(strategy.startFromOrigin !== undefined
        ? { startFromOrigin: strategy.startFromOrigin }
        : {}),
      runSetupScript: strategy.runSetupScript !== false,
      ...(Array.isArray(strategy.repositories) && strategy.repositories.length > 0
        ? { repositories: strategy.repositories }
        : {})
    }
  }
  if (!spec) {
    return { type: 'root', runSetupScript: true }
  }
  if (spec === true) {
    return { type: 'worktree', runSetupScript: true }
  }
  const type = spec.type ?? 'worktree'
  return {
    type,
    ...(typeof spec.baseRef === 'string' && spec.baseRef.trim()
      ? { baseRef: spec.baseRef.trim() }
      : {}),
    ...(typeof spec.slug === 'string' && spec.slug.trim() ? { slug: spec.slug.trim() } : {}),
    ...(typeof spec.worktreePath === 'string' && spec.worktreePath.trim()
      ? { worktreePath: spec.worktreePath.trim() }
      : {}),
    ...(spec.startFromOrigin !== undefined ? { startFromOrigin: spec.startFromOrigin } : {}),
    runSetupScript: spec.runSetupScript !== false,
    ...(Array.isArray(spec.repositories) && spec.repositories.length > 0
      ? { repositories: spec.repositories }
      : {})
  }
}

function rememberBounded<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > MAX_IDEMPOTENCY_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

interface PendingOutputExpectation {
  schema: Record<string, unknown>
  taskId: string | null
  runId: string | null
  submittedOutput: unknown | null
  accepted: boolean
}

interface ListSessionsSnapshot {
  scopeKey: string
  matchedIds: string[]
  remainingIds: string[]
  createdAt: number
}

function compareSessionRecords(
  a: StoredOrchestrationSession,
  b: StoredOrchestrationSession
): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  if (a.sessionId < b.sessionId) return -1
  if (a.sessionId > b.sessionId) return 1
  return 0
}

function reverseSessionContent(content: string, view: 'messages' | 'activity'): string {
  if (view === 'activity') {
    try {
      const parsed = JSON.parse(content) as { tasks?: unknown[]; inbox?: unknown[] }
      if (Array.isArray(parsed.tasks)) parsed.tasks.reverse()
      if (Array.isArray(parsed.inbox)) parsed.inbox.reverse()
      return JSON.stringify(parsed, null, 2)
    } catch {
      return content
    }
  }
  const entries = content.match(/(?:^|\n\n)(\[#\d+ [^\]]+\] [\s\S]*?)(?=\n\n\[#\d+ [^\]]+\] |$)/g)
  if (!entries) return content
  return entries
    .map((entry) => entry.replace(/^\n\n/, ''))
    .reverse()
    .join('\n\n')
}

/**
 * L2 Session Control Plane peer & lifecycle bus.
 *
 * Implements:
 * - `getCapabilities`, `spawnSession`, `listSessions`, `readSession`,
 *   `sendSession` (`auto|queue|steer|restart` + `outputSchema`), `submitOutput`,
 *   `transferSession` (`fork|merge_back`), `worktreeHandoff`, `scheduleCreate`,
 *   `listBoard`, `updateBoard`.
 * - Strict `AGENTS.md` scheduler-decides-executor enforcement with `markSchedulerProfileAuthority`.
 * - Strict monotonic permission ceiling (`target <= caller`, else `PERMISSION_ESCALATION_FORBIDDEN`).
 */
export class SessionBusService {
  private readonly store: SessionOrchestrationStore
  private readonly budgetGuard: OrchestrationBudgetGuard
  private readonly humanInbox: HumanInboxService
  private adapter: SessionExecutionAdapter
  private isEnabledFn: () => boolean
  private readonly getDefaultLeadExecutorProfileIdFn: () => string
  private readonly storeArtifactFn?: SessionBusServiceOptions['storeArtifact']
  private readonly clock: OrchestrationClock
  private getSecrets: () => readonly string[]
  private hooks: SessionBusHooks

  private readonly spawnIdempotency = new Map<string, OrchestrationSpawnSessionResult>()
  private readonly batchCreateIdempotency = new Map<string, OrchestrationCreateThreadsResult>()
  private readonly interruptIdempotency = new Map<string, OrchestrationInterruptSessionResult>()
  private readonly sendIdempotency = new Map<string, OrchestrationSendSessionResult>()
  private readonly scratchBaseDir: string
  private readonly multiRepoCoordinator: MultiRepoWorktreeCoordinator
  private readonly pendingOutputSchemas = new Map<string, PendingOutputExpectation>()
  private readonly acceptedOutputByRunId = new Map<string, { sessionId: string; output: unknown }>()
  private readonly latestSessionOutput = new Map<
    string,
    { runId: string | null; output: unknown }
  >()
  private readonly runOwnerByRunId = new Map<string, string>()
  private readonly listSessionSnapshots = new Map<string, ListSessionsSnapshot>()
  private readonly maxSearchCandidateScan: number
  private readonly worktreeMetaCache = new Map<
    string,
    { branch: string | null; path: string | null }
  >()
  private readonly sessionCwdCache = new Map<string, string>()
  private readonly handedOffSessions = new Map<
    string,
    { address?: string; mode?: string; handedOffAt: number }
  >()
  private readonly waiters = new Set<() => void>()
  private hasParkedWakeupsProbe?: (sessionId: string) => boolean
  private handoffRevision = 0

  private getSummaryRevision(): number {
    return this.store.getMutationRevision() + this.handoffRevision
  }

  constructor(options: SessionBusServiceOptions) {
    this.store = options.store
    this.budgetGuard = options.budgetGuard
    this.humanInbox = options.humanInbox
    this.adapter = options.adapter ?? createDefaultSessionExecutionAdapter(options.store)
    this.isEnabledFn = options.isEnabled ?? (() => true)
    this.getDefaultLeadExecutorProfileIdFn =
      options.getDefaultLeadExecutorProfileId ?? (() => DEFAULT_PI_EXECUTOR_PROFILE_ID)
    this.storeArtifactFn = options.storeArtifact
    this.clock = options.clock ?? systemOrchestrationClock
    this.getSecrets = options.getSecrets ?? (() => [])
    this.hooks = options.hooks ?? {}
    this.maxSearchCandidateScan =
      typeof options.maxSearchCandidateScan === 'number' &&
      Number.isFinite(options.maxSearchCandidateScan) &&
      options.maxSearchCandidateScan > 0
        ? Math.floor(options.maxSearchCandidateScan)
        : DEFAULT_MAX_SEARCH_CANDIDATE_SCAN
    this.scratchBaseDir =
      options.scratchBaseDir?.trim() || path.join(os.tmpdir(), 'tuff-scratch-workspaces')
    this.multiRepoCoordinator = new MultiRepoWorktreeCoordinator({
      store: this.store,
      worktreeManager: options.worktreeManager ?? gitWorktreeManager,
      getSecrets: () => this.getSecrets()
    })
  }

  setAdapter(adapter: SessionExecutionAdapter): void {
    this.adapter = adapter
  }

  getAdapter(): SessionExecutionAdapter {
    return this.adapter
  }

  setHooks(hooks: SessionBusHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  setSecretProvider(provider: () => readonly string[]): void {
    this.getSecrets = provider
  }

  setEnabledProvider(provider: () => boolean): void {
    this.isEnabledFn = provider
  }

  setHasParkedWakeupsProbe(probe: ((sessionId: string) => boolean) | undefined): void {
    this.hasParkedWakeupsProbe = probe
  }

  notifyWaiters(): void {
    for (const wake of this.waiters) wake()
  }

  /**
   * Recursively counts non-terminal descendant tasks spawned by `rootSessionId` or any of its
   * child sessions (`Lead -> Mid -> Leaf`) for `waitSession({ untilDelegatedWorkSettled: true })` (L019).
   */
  async countPendingDescendantTasks(rootSessionId: string): Promise<number> {
    const visited = new Set<string>([rootSessionId])
    const queue: string[] = [rootSessionId]
    let pendingCount = 0

    while (queue.length > 0) {
      const current = queue.shift()!
      const children = await this.store.listTasks({
        parentSessionId: current,
        limit: 200
      })
      for (const task of children) {
        if (
          task.status !== 'completed' &&
          task.status !== 'failed' &&
          task.status !== 'cancelled'
        ) {
          pendingCount += 1
        }
        if (task.childSessionId && !visited.has(task.childSessionId)) {
          visited.add(task.childSessionId)
          queue.push(task.childSessionId)
        }
      }
    }

    return pendingCount
  }

  getSessionCwd(sessionId: string): string | null {
    return this.sessionCwdCache.get(sessionId) ?? null
  }

  private rememberRunOwner(runId: string | null | undefined, sessionId: string): void {
    const normalized = runId?.trim()
    if (normalized) {
      rememberBounded(this.runOwnerByRunId, normalized, sessionId)
    }
  }

  private clearSessionLatestOutput(sessionId: string, keepRunId?: string | null): void {
    const latest = this.latestSessionOutput.get(sessionId)
    if (latest && (!keepRunId || latest.runId !== keepRunId)) {
      this.latestSessionOutput.delete(sessionId)
    }
    const pending = this.pendingOutputSchemas.get(sessionId)
    if (pending && pending.accepted && (!keepRunId || pending.runId !== keepRunId)) {
      this.pendingOutputSchemas.delete(sessionId)
    }
  }

  private pruneListSnapshots(): void {
    const now = this.clock.now()
    for (const [id, entry] of this.listSessionSnapshots) {
      if (now - entry.createdAt > LIST_SESSION_SNAPSHOT_TTL_MS) {
        this.listSessionSnapshots.delete(id)
      }
    }
    while (this.listSessionSnapshots.size > MAX_LIST_SESSION_SNAPSHOTS) {
      const oldest = this.listSessionSnapshots.keys().next().value
      if (oldest === undefined) break
      this.listSessionSnapshots.delete(oldest)
    }
  }

  private createListSnapshot(
    scopeKey: string,
    matchedIds: string[],
    remainingIds: string[]
  ): string {
    this.pruneListSnapshots()
    const snapshotId = randomUUID().replace(/-/g, '').slice(0, 16)
    this.listSessionSnapshots.set(snapshotId, {
      scopeKey,
      matchedIds,
      remainingIds,
      createdAt: this.clock.now()
    })
    this.pruneListSnapshots()
    return snapshotId
  }

  getSubmittedOutputForSession(
    sessionId: string,
    runId?: string | null
  ): { accepted: boolean; output: unknown | null } | null {
    const normalizedRunId = runId?.trim()
    if (normalizedRunId) {
      const byRun = this.acceptedOutputByRunId.get(normalizedRunId)
      if (byRun && byRun.sessionId === sessionId) {
        return { accepted: true, output: byRun.output }
      }
      const pending = this.pendingOutputSchemas.get(sessionId)
      if (pending && pending.accepted && pending.runId === normalizedRunId) {
        return { accepted: true, output: pending.submittedOutput }
      }
      return null
    }
    const latest = this.latestSessionOutput.get(sessionId)
    if (latest) {
      return { accepted: true, output: latest.output }
    }
    const entry = this.pendingOutputSchemas.get(sessionId)
    if (!entry) return null
    return { accepted: entry.accepted, output: entry.submittedOutput }
  }

  registerExpectedOutputSchema(
    sessionId: string,
    schema: Record<string, unknown>,
    taskId: string | null = null,
    runId: string | null = null
  ): void {
    const normalizedRunId = runId?.trim() || null
    this.latestSessionOutput.delete(sessionId)
    this.pendingOutputSchemas.set(sessionId, {
      schema,
      taskId,
      runId: normalizedRunId,
      submittedOutput: null,
      accepted: false
    })
    // L024: Durably persist output contract in SQLite so retries & waitSession survive restarts.
    void this.store
      .upsertOutputContract({
        sessionId,
        runId: normalizedRunId,
        taskId,
        schema,
        accepted: false
      })
      .catch(() => undefined)
  }

  /**
   * L024: Awaits SQLite durability for an expected output schema contract.
   */
  async registerExpectedOutputSchemaDurable(
    sessionId: string,
    schema: Record<string, unknown>,
    taskId: string | null = null,
    runId: string | null = null
  ): Promise<void> {
    const normalizedRunId = runId?.trim() || null
    this.latestSessionOutput.delete(sessionId)
    this.pendingOutputSchemas.set(sessionId, {
      schema,
      taskId,
      runId: normalizedRunId,
      submittedOutput: null,
      accepted: false
    })
    await this.store.upsertOutputContract({
      sessionId,
      runId: normalizedRunId,
      taskId,
      schema,
      accepted: false
    })
  }

  /**
   * L024: Hydrates accepted submitted output from SQLite `orchestration_output_contracts`
   * when the in-memory hot cache misses (e.g. after cold process restart).
   */
  async getSubmittedOutputForSessionDurable(
    sessionId: string,
    runId?: string | null
  ): Promise<{ accepted: boolean; output: unknown | null } | null> {
    const cached = this.getSubmittedOutputForSession(sessionId, runId)
    if (cached?.accepted) return cached
    const contract = await this.store.getLatestOutputContract(sessionId, runId).catch(() => null)
    if (!contract || !contract.accepted) return cached
    if (runId?.trim() && contract.runId !== runId.trim()) return cached
    this.latestSessionOutput.set(sessionId, {
      runId: contract.runId,
      output: contract.submitted
    })
    if (contract.runId) {
      this.rememberRunOwner(contract.runId, sessionId)
      rememberBounded(this.acceptedOutputByRunId, contract.runId, {
        sessionId,
        output: contract.submitted
      })
    }
    return { accepted: true, output: contract.submitted }
  }

  clearExpectedOutputSchema(sessionId: string): void {
    this.pendingOutputSchemas.delete(sessionId)
  }

  listSchedules(_targetSessionId?: string): SessionScheduleRecord[] {
    return []
  }

  private resolveCallerEnvironmentId(caller?: OrchestrationCallerContext): string | undefined {
    const envId = caller?.environmentId?.trim()
    return envId || undefined
  }

  private canAccessSession(
    session: Pick<StoredOrchestrationSession, 'permissionCeiling' | 'environmentId'>,
    caller: OrchestrationCallerContext
  ): boolean {
    if (comparePermissionLevel(session.permissionCeiling, caller.permissionCeiling) > 0) {
      return false
    }
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    if (callerEnv && session.environmentId !== callerEnv) {
      return false
    }
    return true
  }

  private assertSessionAccessible(
    session: Pick<StoredOrchestrationSession, 'permissionCeiling' | 'environmentId'>,
    caller: OrchestrationCallerContext,
    subject: string
  ): void {
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    if (callerEnv && session.environmentId !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot access ${subject} in environment '${session.environmentId}'`
      )
    }
    assertMonotonicPermissionCeiling(session.permissionCeiling, caller.permissionCeiling, subject)
  }

  private emitSessionUpdated(
    session: OrchestrationSessionSummary,
    reason: OrchestrationSessionUpdatedPayload['reason']
  ): void {
    for (const wake of this.waiters) wake()
    try {
      this.hooks.onSessionUpdated?.({ session, reason })
    } catch {
      // Broadcast errors must not abort control-plane operations.
    }
  }

  private emitBoardUpdated(
    item: OrchestrationBoardUpdatedPayload['item'],
    reason: OrchestrationBoardUpdatedPayload['reason']
  ): void {
    try {
      this.hooks.onBoardUpdated?.({ item, reason })
    } catch {
      // Broadcast errors must not abort control-plane operations.
    }
  }

  async resolveExplicitExecutor(
    executorProfileId: unknown,
    environmentId = 'local'
  ): Promise<{
    profileId: string
    executorKind: string
    runtimeProvider: AiRuntimeProviderId
    descriptor: SessionExecutorDescriptor | null
  }> {
    const executors = await this.adapter.listExecutors(environmentId)
    return validateExplicitExecutorProfile(executorProfileId, executors)
  }

  private projectSessionSummary(
    record: StoredOrchestrationSession,
    pendingInboxCount: number,
    activeTask: { id: string; status: string } | null,
    latestTask: { id: string; status: string } | null,
    worktreeInfo: { branch: string | null; path: string | null } | null,
    summaryRevision: number
  ): OrchestrationSessionSummary {
    let projectedState: OrchestrationSessionState = record.state
    if (
      this.handedOffSessions.has(record.sessionId) &&
      projectedState !== 'failed' &&
      projectedState !== 'cancelled' &&
      projectedState !== 'completed'
    ) {
      projectedState = 'handed_off'
    } else if (
      (pendingInboxCount > 0 || activeTask?.status === 'waiting_human') &&
      projectedState !== 'failed' &&
      projectedState !== 'cancelled'
    ) {
      projectedState = 'waiting_human'
    } else if (activeTask?.status === 'dispatched' && projectedState === 'idle') {
      projectedState = 'working'
    } else if (projectedState === 'idle' && !activeTask && latestTask?.status === 'completed') {
      projectedState = 'completed'
    }

    const nowMs = this.clock.now()
    const effectiveSnoozedUntil =
      record.snoozedUntil !== null && record.snoozedUntil > nowMs ? record.snoozedUntil : null

    return {
      sessionId: record.sessionId,
      title: record.title,
      projectId: record.projectId,
      role: record.role,
      parentSessionId: record.parentSessionId,
      rootRunGroupId: record.rootRunGroupId,
      executorProfileId: record.executorProfileId,
      executorKind: record.executorKind,
      runtimeProvider: runtimeProviderForCliProfile(record.executorProfileId),
      permissionCeiling: record.permissionCeiling,
      worktreeId: record.worktreeId,
      worktreeBranch: worktreeInfo?.branch ?? null,
      worktreePath: worktreeInfo?.path ?? null,
      environmentId: record.environmentId,
      state: projectedState,
      activeTaskId: activeTask?.id ?? null,
      activeRunId: record.activeRunId,
      pendingInboxCount,
      summaryRevision,
      pinned: record.pinned,
      settled: record.settled,
      archived: record.archived,
      unread: record.unread,
      snoozedUntil: effectiveSnoozedUntil,
      pendingSettleOnTurnEnd: record.pendingSettleOnTurnEnd,
      interactionMode: record.interactionMode,
      providerOptions: record.providerOptions,
      providerInstanceId: record.providerInstanceId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  async buildSessionSummary(
    record: StoredOrchestrationSession
  ): Promise<OrchestrationSessionSummary> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const revBefore = this.getSummaryRevision()
      const currentRecord = (await this.store.getSessionRecord(record.sessionId)) ?? record
      const [pendingInboxCount, activeTasks, latestChildTasks, worktreeInfo] = await Promise.all([
        this.store.countPendingInboxItems(currentRecord.sessionId),
        this.store.listTasks({
          childSessionId: currentRecord.sessionId,
          statuses: ['dispatched', 'waiting_human', 'ready', 'pending'],
          limit: 1
        }),
        currentRecord.state === 'idle'
          ? this.store.listTasks({
              childSessionId: currentRecord.sessionId,
              limit: 1
            })
          : Promise.resolve([]),
        this.resolveWorktreeMeta(currentRecord.worktreeId)
      ])
      const revAfter = this.getSummaryRevision()
      if (revBefore === revAfter || attempt === 2) {
        return this.projectSessionSummary(
          currentRecord,
          pendingInboxCount,
          activeTasks[0] ?? null,
          latestChildTasks[0] ?? null,
          worktreeInfo,
          revBefore
        )
      }
    }
    // Unreachable, satisfies strict return typing.
    return this.projectSessionSummary(record, 0, null, null, null, this.getSummaryRevision())
  }

  /**
   * Projects a session summary from the EXACT `record` version supplied by the caller
   * without re-reading the session row from SQLite, keeping nested summary fields and
   * top-level fields guaranteed consistent to a single record version.
   */
  private async buildSessionSummaryForExactRecord(
    record: StoredOrchestrationSession
  ): Promise<OrchestrationSessionSummary> {
    const rev = this.getSummaryRevision()
    const [pendingInboxCount, activeTasks, latestChildTasks, worktreeInfo] = await Promise.all([
      this.store.countPendingInboxItems(record.sessionId),
      this.store.listTasks({
        childSessionId: record.sessionId,
        statuses: ['dispatched', 'waiting_human', 'ready', 'pending'],
        limit: 1
      }),
      record.state === 'idle'
        ? this.store.listTasks({
            childSessionId: record.sessionId,
            limit: 1
          })
        : Promise.resolve([]),
      this.resolveWorktreeMeta(record.worktreeId)
    ])
    return this.projectSessionSummary(
      record,
      pendingInboxCount,
      activeTasks[0] ?? null,
      latestChildTasks[0] ?? null,
      worktreeInfo,
      rev
    )
  }

  /**
   * Batch-projects session summaries in O(1) SQLite queries (1 session batch read + 1 grouped
   * inbox count + 1 `IN (...)` task lookup + deduplicated worktree metadata) inside a
   * revision-checked read so stale session records can never be stamped with a newer revision.
   */
  async buildSessionSummariesBatch(
    records: readonly StoredOrchestrationSession[]
  ): Promise<OrchestrationSessionSummary[]> {
    if (records.length === 0) return []
    const sessionIds = records.map((record) => record.sessionId)

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const revBefore = this.getSummaryRevision()
      const freshById = await this.store.getSessionRecordsByIds(sessionIds)
      const currentRecords = records.map((record) => freshById.get(record.sessionId) ?? record)
      const uniqueWorktreeIds = Array.from(
        new Set(
          currentRecords
            .map((record) => record.worktreeId)
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
        )
      )
      const [pendingCounts, tasksByChildSession, worktreeEntries] = await Promise.all([
        this.store.countPendingInboxItemsBySessions(sessionIds),
        this.store.listTasksByChildSessions(sessionIds),
        Promise.all(
          uniqueWorktreeIds.map(
            async (worktreeId) => [worktreeId, await this.resolveWorktreeMeta(worktreeId)] as const
          )
        )
      ])
      const revAfter = this.getSummaryRevision()
      if (revBefore === revAfter || attempt === 2) {
        const worktreeById = new Map(worktreeEntries)
        const activeStatuses = new Set(['dispatched', 'waiting_human', 'ready', 'pending'])

        return currentRecords.map((record) => {
          const childTasks = tasksByChildSession.get(record.sessionId) ?? []
          const activeTask = childTasks.find((task) => activeStatuses.has(task.status)) ?? null
          const latestTask = childTasks[0] ?? null
          return this.projectSessionSummary(
            record,
            pendingCounts.get(record.sessionId) ?? 0,
            activeTask,
            latestTask,
            record.worktreeId ? (worktreeById.get(record.worktreeId) ?? null) : null,
            revBefore
          )
        })
      }
    }
    return []
  }

  /**
   * Updates persisted session state/run metadata and emits `sessionUpdated` push broadcast so
   * 0 Hz push-only renderer surfaces stay synchronized across all task lifecycle transitions.
   */
  async updateSessionState(
    sessionId: string,
    patch: { state: OrchestrationSessionState; activeRunId?: string | null },
    reason: OrchestrationSessionUpdatedPayload['reason'] = 'state_changed'
  ): Promise<StoredOrchestrationSession | null> {
    if (patch.state === 'handed_off') {
      this.handedOffSessions.set(sessionId, { handedOffAt: this.clock.now() })
      this.handoffRevision += 1
    } else if (this.handedOffSessions.delete(sessionId)) {
      this.handoffRevision += 1
    }
    if (patch.activeRunId) {
      this.rememberRunOwner(patch.activeRunId, sessionId)
      this.clearSessionLatestOutput(sessionId, patch.activeRunId)
    }
    const updated = await this.store.updateSessionMetadata(sessionId, patch)
    if (updated) {
      const summary = await this.buildSessionSummary(updated)
      const effectiveSummary =
        patch.state === 'completed' && summary.state === 'idle'
          ? { ...summary, state: 'completed' as const }
          : summary
      this.emitSessionUpdated(effectiveSummary, reason)
    }
    return updated
  }

  isSessionHandedOff(sessionId: string): boolean {
    return this.handedOffSessions.has(sessionId)
  }

  async markSessionHandedOff(
    sessionId: string,
    meta?: { address?: string; mode?: string }
  ): Promise<StoredOrchestrationSession | null> {
    this.handedOffSessions.set(sessionId, {
      ...(meta?.address ? { address: meta.address } : {}),
      ...(meta?.mode ? { mode: meta.mode } : {}),
      handedOffAt: this.clock.now()
    })
    this.handoffRevision += 1
    const existing = await this.store.getSessionRecord(sessionId)
    if (!existing) return null
    const updated = await this.store.updateSessionMetadata(sessionId, {
      state: 'handed_off',
      activeRunId: null
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }
    return updated
  }

  async clearSessionHandedOff(sessionId: string): Promise<void> {
    const existed = this.handedOffSessions.delete(sessionId)
    if (!existed) return
    this.handoffRevision += 1
    const existing = await this.store.getSessionRecord(sessionId)
    if (existing) {
      this.emitSessionUpdated(await this.buildSessionSummary(existing), 'state_changed')
    }
  }

  private async resolveWorktreeMeta(
    worktreeId: string | null
  ): Promise<{ branch: string | null; path: string | null } | null> {
    if (!worktreeId) return null
    const cached = this.worktreeMetaCache.get(worktreeId)
    if (cached) return cached
    if (this.adapter.getWorktreeInfo) {
      const info = await this.adapter.getWorktreeInfo(worktreeId)
      if (info) {
        this.worktreeMetaCache.set(worktreeId, info)
        return info
      }
    }
    return null
  }

  // ===========================================================================
  // Control Plane Actions
  // ===========================================================================

  async getCapabilities(
    caller: OrchestrationCallerContext,
    request?: OrchestrationGetCapabilitiesRequest
  ): Promise<OrchestrationCapabilitiesSnapshot> {
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const requestedEnv = request?.environmentId?.trim()
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot query capabilities for environment '${requestedEnv}'`
      )
    }
    const environmentId = callerEnv || requestedEnv || 'local'
    const rawExecutors = await this.adapter.listExecutors(environmentId)
    const searchNeedle = request?.search?.trim().toLocaleLowerCase() ?? ''
    const includeFullCatalog = request?.includeFullCatalog === true
    const secrets = this.getSecrets()

    const defaultOptionsSchema: Record<
      string,
      { type: string; enum?: string[]; description?: string }
    > = {
      interactionMode: {
        type: 'string',
        enum: ['default', 'plan'],
        description: 'Execution interaction mode (plan enforces read-only planning)'
      },
      reasoningEffort: {
        type: 'string',
        enum: ['auto', 'low', 'medium', 'high', 'max'],
        description: 'Reasoning effort level'
      }
    }

    const enriched: SessionExecutorDescriptor[] = rawExecutors.map((exec) => ({
      ...exec,
      label: redactOrchestrationText(exec.label, secrets).text,
      providerInstanceId: exec.providerInstanceId ?? 'default',
      optionsSchema: exec.optionsSchema ?? defaultOptionsSchema,
      models: exec.models.map((m) => redactOrchestrationText(m, secrets).text)
    }))

    const filtered = searchNeedle
      ? enriched.filter((exec) => {
          const haystacks = [
            exec.profileId,
            exec.label,
            exec.executorKind,
            exec.providerInstanceId ?? '',
            ...exec.models,
            ...Object.keys(exec.optionsSchema ?? {})
          ]
          return haystacks.some((field) => field.toLocaleLowerCase().includes(searchNeedle))
        })
      : enriched

    // Compact mode (L013): strictly bound serialized snapshot <= 8 KiB when includeFullCatalog !== true.
    let executors = filtered.map((exec) =>
      includeFullCatalog
        ? exec
        : {
            ...exec,
            models: exec.models.slice(0, 6)
          }
    )

    const buildSnapshot = (
      list: SessionExecutorDescriptor[]
    ): OrchestrationCapabilitiesSnapshot => ({
      protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      guideResourceUri: ORCHESTRATION_GUIDE_RESOURCE_URI,
      guideSummary: ORCHESTRATION_GUIDE_SUMMARY,
      enabled: this.isEnabledFn(),
      environmentId,
      defaultLeadExecutorProfileId: this.getDefaultLeadExecutorProfileIdFn(),
      callerPermissionCeiling: caller.permissionCeiling,
      budgetPolicy: this.budgetGuard.getPolicy(caller.runGroupId),
      executors: list,
      generatedAt: this.clock.now()
    })

    let snapshot = buildSnapshot(executors)
    if (!includeFullCatalog && Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 8192) {
      executors = executors.map((exec) => ({
        ...exec,
        models: exec.models.slice(0, 2),
        optionsSchema: undefined
      }))
      snapshot = {
        ...buildSnapshot(executors),
        guideSummary: sliceBoundedUtf16(ORCHESTRATION_GUIDE_SUMMARY, 0, 512, 512).content
      }
    }
    return snapshot
  }

  async spawnSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationSpawnSessionRequest
  ): Promise<OrchestrationSpawnSessionResult> {
    const callerKey = caller.sessionId ?? caller.kind
    const clientRequestId = request.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.spawnIdempotency.get(`${callerKey}\0${clientRequestId}`)
      if (cached) {
        return { ...cached, deduplicated: true }
      }
    }

    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const requestedEnv = request.environmentId?.trim()
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        `Caller environment '${callerEnv}' cannot spawn a session in environment '${requestedEnv}'`
      )
    }
    const environmentId = requestedEnv || callerEnv || 'local'
    const resolved = await this.resolveExplicitExecutor(request.executorProfileId, environmentId)

    if (request.permissionMode !== undefined) {
      if (!isSessionPermissionLevel(request.permissionMode)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Invalid permissionMode '${String(request.permissionMode)}'`
        )
      }
      assertMonotonicPermissionCeiling(
        request.permissionMode,
        caller.permissionCeiling,
        'spawned session'
      )
    }
    const effectiveCeiling = clampPermissionCeiling(
      request.permissionMode,
      caller.permissionCeiling
    )

    const parentSessionId =
      caller.kind === 'session'
        ? (caller.sessionId ?? null)
        : (request.parentSessionId ?? caller.sessionId ?? null)
    const runGroupId =
      request.rootRunGroupId?.trim() ||
      caller.runGroupId ||
      (parentSessionId
        ? (await this.store.getSessionRecord(parentSessionId))?.rootRunGroupId
        : null) ||
      `rg_${randomUUID()}`

    const nextHopDepth = caller.kind === 'session' ? caller.hopDepth + 1 : 0
    if (caller.kind === 'session') {
      const hopCheck = this.budgetGuard.checkHopDepth(runGroupId, nextHopDepth, {
        sessionId: caller.sessionId
      })
      if (!hopCheck.allowed) {
        if (caller.sessionId) {
          await this.humanInbox.createBudgetEscalation({
            sessionId: caller.sessionId,
            payload: {
              runGroupId,
              reason: 'hop_depth',
              currentCount: hopCheck.currentCount,
              limit: hopCheck.limit,
              summary: hopCheck.message ?? 'Delegation hop depth exceeded'
            }
          })
        }
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.HopDepthExceeded,
          hopCheck.message ?? 'Delegation hop depth exceeded',
          { runGroupId, currentCount: hopCheck.currentCount, limit: hopCheck.limit }
        )
      }
      if (parentSessionId) {
        const activeChildren = await this.store.countTasksByParentAndStatus(parentSessionId, [
          'dispatched'
        ])
        this.budgetGuard.assertConcurrentChildren(runGroupId, activeChildren)
      }
    }

    const sessionId = `sess_${randomUUID()}`
    const initialPrompt = request.initialPrompt?.trim()
    const preallocatedRunId = initialPrompt ? `orch_run_${randomUUID()}` : null
    let worktreeId: string | null = null
    let worktreePath: string | null = null
    let worktreeBranch: string | null = null
    let scratchDir: string | null = null

    const resolvedStrategy = resolveWorkspaceStrategy(request.worktree, request.workspaceStrategy)
    const requestsWorktree =
      resolvedStrategy.type === 'worktree' || resolvedStrategy.type === 'existing_worktree'
    if (request.scratch === true) {
      if (request.projectId || requestsWorktree) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.ScratchWorkspaceConflict,
          'scratch: true is mutually exclusive with projectId and worktree isolation'
        )
      }
      scratchDir = await this.allocateScratchDirectory(sessionId)
    }

    let startedFromOrigin: boolean | undefined
    let setupArtifactId: string | null = null
    let multiRepoPromptSuffix = ''

    const projectConfig = request.projectId
      ? ((await this.adapter.getProjectConfig?.(request.projectId)) ?? null)
      : null

    if (resolvedStrategy.type === 'existing_worktree') {
      if (!this.adapter.attachExistingWorktree) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.WorktreeError,
          'Attaching an existing worktree is not supported by the active execution adapter'
        )
      }
      const repoRoot = request.cwd?.trim() || projectConfig?.rootPath
      const existingWtPath = resolvedStrategy.worktreePath?.trim()
      if (!repoRoot || !existingWtPath) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.WorktreeError,
          'cwd/project root and workspaceStrategy.worktreePath are required for existing_worktree'
        )
      }
      let attached: SessionWorktreeAcquisition
      try {
        attached = await this.adapter.attachExistingWorktree({
          sessionId,
          ...(preallocatedRunId ? { runId: preallocatedRunId } : {}),
          repoRoot,
          worktreePath: existingWtPath
        })
      } catch (error) {
        if (error instanceof SessionOrchestrationError) throw error
        const msg = isGitWorktreeError(error)
          ? `${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error)
        throw new SessionOrchestrationError(SessionOrchestrationErrorCode.WorktreeError, msg)
      }
      worktreeId = attached.worktreeId
      worktreePath = attached.worktreePath
      worktreeBranch = attached.branch
      startedFromOrigin = false
      this.worktreeMetaCache.set(worktreeId, { branch: worktreeBranch, path: worktreePath })
    } else if (resolvedStrategy.type === 'worktree') {
      const effectiveStartFromOrigin =
        resolvedStrategy.startFromOrigin ??
        (await this.adapter.getDefaultStartFromOrigin?.(environmentId)) ??
        false
      const explicitRepos = resolvedStrategy.repositories
      const trackedFolders = projectConfig?.trackedFolders ?? []
      const multiRepoTargets =
        explicitRepos && explicitRepos.length > 0
          ? resolveTargetMultiRepoList(trackedFolders, explicitRepos)
          : trackedFolders.length > 1
            ? resolveTargetMultiRepoList(trackedFolders)
            : []

      if (multiRepoTargets.length > 1) {
        const multi = await this.multiRepoCoordinator.acquireMultiRepoWorktrees({
          sessionId,
          runId: preallocatedRunId ?? `orch_${randomUUID()}`,
          repositories: multiRepoTargets,
          baseRef: resolvedStrategy.baseRef,
          slug: resolvedStrategy.slug,
          startFromOrigin: effectiveStartFromOrigin
        })
        worktreeId = multi.primary.worktreeId
        worktreePath = multi.primary.worktreePath
        worktreeBranch = multi.primary.branch
        multiRepoPromptSuffix = multi.promptMappingSection
        for (const rec of multi.records) {
          this.worktreeMetaCache.set(rec.worktreeId, { branch: rec.branch, path: rec.worktreePath })
        }
      } else {
        if (!this.adapter.acquireWorktree) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeError,
            'Worktree acquisition is not supported by the active execution adapter'
          )
        }
        const repoRoot = multiRepoTargets[0] || request.cwd?.trim() || projectConfig?.rootPath
        if (!repoRoot) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeError,
            'cwd (git repository root) is required when requesting a worktree'
          )
        }
        const acquired = await this.adapter.acquireWorktree({
          sessionId,
          ...(preallocatedRunId ? { runId: preallocatedRunId } : {}),
          repoRoot,
          baseRef: resolvedStrategy.baseRef,
          slug: resolvedStrategy.slug,
          ...(effectiveStartFromOrigin ? { startFromOrigin: true } : {})
        })
        worktreeId = acquired.worktreeId
        worktreePath = acquired.worktreePath
        worktreeBranch = acquired.branch
        startedFromOrigin = acquired.startedFromOrigin
        this.worktreeMetaCache.set(worktreeId, { branch: worktreeBranch, path: worktreePath })

        if (resolvedStrategy.runSetupScript) {
          setupArtifactId = await this.runAndVerifyWorktreeSetupScripts({
            sessionId,
            worktreeId,
            worktreePath,
            projectConfig
          })
        }
      }
    }

    const role: OrchestrationSessionRole =
      request.role ?? (caller.kind === 'session' ? 'worker' : 'peer')

    const stored = await this.store.ensureSessionRecord({
      sessionId,
      title: request.title?.trim() || 'Orchestrated Session',
      projectId: request.scratch ? null : (request.projectId ?? null),
      role,
      parentSessionId,
      rootRunGroupId: runGroupId,
      executorProfileId: resolved.profileId,
      executorKind: resolved.executorKind,
      model: request.model?.trim() || null,
      permissionCeiling: effectiveCeiling,
      worktreeId,
      environmentId,
      state: 'idle',
      ...(request.interactionMode ? { interactionMode: request.interactionMode } : {}),
      ...(request.providerOptions ? { providerOptions: request.providerOptions } : {}),
      ...(request.providerInstanceId !== undefined
        ? { providerInstanceId: request.providerInstanceId }
        : {})
    })

    const resolvedSessionCwd = scratchDir ?? worktreePath ?? request.cwd?.trim() ?? null
    if (resolvedSessionCwd) {
      this.sessionCwdCache.set(sessionId, resolvedSessionCwd)
    }

    let preparedAttachments: {
      attachments: OrchestrationAttachmentRef[]
      textSuffix: string
    } | null = null
    if (request.attachments && request.attachments.length > 0) {
      preparedAttachments = await this.validateAndPrepareAttachments(
        sessionId,
        resolved.profileId,
        request.attachments
      )
    }

    let activeRunId: string | null = null
    if (initialPrompt || preparedAttachments) {
      const promptWithAttachments = [
        initialPrompt ?? '',
        multiRepoPromptSuffix,
        preparedAttachments?.textSuffix ?? ''
      ]
        .filter((part) => part.length > 0)
        .join('\n\n')
      const invokeOptions = markSchedulerProfileAuthority(
        {
          metadata: {
            profileId: resolved.profileId,
            sessionId,
            runGroupId
          }
        },
        resolved.profileId
      )
      const dispatch = await this.adapter.dispatchSession({
        sessionId,
        ...(preallocatedRunId ? { runId: preallocatedRunId } : {}),
        runGroupId,
        executorProfileId: resolved.profileId,
        invokeOptions,
        model: request.model?.trim() || null,
        prompt: promptWithAttachments || 'Attached files for inspection.',
        mode: 'auto',
        permissionCeiling: effectiveCeiling,
        cwd: resolvedSessionCwd,
        worktreeId,
        worktreePath,
        ...(preparedAttachments?.attachments.length
          ? { attachments: preparedAttachments.attachments }
          : {}),
        ...(request.interactionMode ? { interactionMode: request.interactionMode } : {}),
        ...(request.providerOptions ? { providerOptions: request.providerOptions } : {}),
        ...(request.providerInstanceId ? { providerInstanceId: request.providerInstanceId } : {}),
        hopDepth: nextHopDepth,
        dispatchKind: 'initial'
      })
      activeRunId = dispatch.runId ?? null
      this.rememberRunOwner(activeRunId, sessionId)
      await this.store.updateSessionMetadata(sessionId, {
        state: dispatch.accepted ? 'working' : 'idle',
        activeRunId
      })
    }

    const freshRecord = (await this.store.getSessionRecord(sessionId)) ?? stored
    const summary = await this.buildSessionSummary(freshRecord)
    this.emitSessionUpdated(summary, 'created')

    const result: OrchestrationSpawnSessionResult = {
      sessionId,
      session: summary,
      worktreePath,
      worktreeBranch,
      ...(startedFromOrigin !== undefined ? { startedFromOrigin } : {}),
      ...(setupArtifactId !== null ? { setupArtifactId } : {}),
      ...(scratchDir ? { scratchDir } : {}),
      deduplicated: false
    }

    if (clientRequestId) {
      rememberBounded(this.spawnIdempotency, `${callerKey}\0${clientRequestId}`, result)
    }

    return result
  }

  /**
   * Internal helper used by `TaskDagEngine` to materialize an isolated child session
   * (clean context — zero raw parent history copied) and dispatch it with explicit
   * Main-only scheduler authority (`markSchedulerProfileAuthority`).
   */
  async dispatchTaskExecution(params: {
    taskId: string
    runGroupId: string
    parentSessionId: string
    existingChildSessionId?: string | null
    /** Optional pre-allocated authoritative run ID shared between worktree lease, task, and run. */
    runId?: string | null
    title: string
    objective: string
    prompt: string
    executorProfileId: string
    model?: string | null
    permissionCeiling: SessionPermissionLevel
    cwd?: string | null
    projectId?: string | null
    worktree?: OrchestrationWorktreeSpec
    environmentId?: string
    upstreamTasks?: OrchestrationUpstreamTaskResult[]
    outputSchema?: Record<string, unknown> | null
    hopDepth: number
    /** Re-checks that the caller's atomic task claim is still active before persisting/admitting. */
    assertClaimValid?: () => Promise<boolean>
  }): Promise<{
    childSessionId: string
    runId: string | null
    worktreeId: string | null
    worktreePath: string | null
    worktreeBranch: string | null
  }> {
    const environmentId = params.environmentId?.trim() || 'local'
    const resolved = await this.resolveExplicitExecutor(params.executorProfileId, environmentId)

    const effectiveRunId = params.runId?.trim() || `orch_run_${randomUUID()}`
    let childSessionId = params.existingChildSessionId?.trim() || ''
    let worktreeId: string | null = null
    let newlyAcquiredWorktreeId: string | null = null
    let worktreePath: string | null = null
    let worktreeBranch: string | null = null

    const releaseAcquiredWorktree = async (): Promise<void> => {
      if (!newlyAcquiredWorktreeId) return
      const targetId = newlyAcquiredWorktreeId
      newlyAcquiredWorktreeId = null
      this.worktreeMetaCache.delete(targetId)
      await this.adapter.releaseWorktreeIfClean?.(targetId).catch(() => undefined)
    }

    const existingSession = childSessionId
      ? await this.store.getSessionRecord(childSessionId)
      : null

    if (!existingSession) {
      if (!childSessionId) {
        childSessionId = `sess_${randomUUID()}`
      }
      const taskStrategy = resolveWorkspaceStrategy(params.worktree, undefined)
      if (taskStrategy.type === 'existing_worktree' && this.adapter.attachExistingWorktree) {
        const repoRoot = params.cwd?.trim()
        const existingWtPath = taskStrategy.worktreePath?.trim()
        if (!repoRoot || !existingWtPath) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeError,
            'cwd and worktreePath are required for existing_worktree task strategy'
          )
        }
        const attached = await this.adapter.attachExistingWorktree({
          sessionId: childSessionId,
          runId: effectiveRunId,
          repoRoot,
          worktreePath: existingWtPath
        })
        worktreeId = attached.worktreeId
        worktreePath = attached.worktreePath
        worktreeBranch = attached.branch
        this.worktreeMetaCache.set(worktreeId, { branch: worktreeBranch, path: worktreePath })
      } else if (taskStrategy.type === 'worktree' && this.adapter.acquireWorktree) {
        const repoRoot = params.cwd?.trim()
        if (!repoRoot) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeError,
            'cwd (git repository root) is required when delegating a task with worktree isolation'
          )
        }
        const effectiveStartFromOrigin =
          taskStrategy.startFromOrigin ??
          (await this.adapter.getDefaultStartFromOrigin?.(environmentId)) ??
          false
        const acquired = await this.adapter.acquireWorktree({
          sessionId: childSessionId,
          runId: effectiveRunId,
          repoRoot,
          baseRef: taskStrategy.baseRef,
          slug: taskStrategy.slug ?? `task-${params.taskId.slice(-8)}`,
          ...(effectiveStartFromOrigin ? { startFromOrigin: true } : {})
        })
        worktreeId = acquired.worktreeId
        newlyAcquiredWorktreeId = acquired.worktreeId
        worktreePath = acquired.worktreePath
        worktreeBranch = acquired.branch
        this.worktreeMetaCache.set(worktreeId, { branch: worktreeBranch, path: worktreePath })
        if (taskStrategy.runSetupScript && params.projectId) {
          const projectConfig = (await this.adapter.getProjectConfig?.(params.projectId)) ?? null
          await this.runAndVerifyWorktreeSetupScripts({
            sessionId: childSessionId,
            worktreeId,
            worktreePath,
            projectConfig
          })
        }
      }

      // If the task claim was cancelled/superseded while worktree setup ran, clean up the
      // newly acquired worktree and abort BEFORE creating the worker record or admitting a turn.
      if (params.assertClaimValid && !(await params.assertClaimValid())) {
        await releaseAcquiredWorktree()
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Task '${params.taskId}' dispatch claim lost ownership before session creation`
        )
      }

      const created = await this.store.ensureSessionRecord({
        sessionId: childSessionId,
        title: params.title,
        projectId: params.projectId ?? null,
        role: 'worker',
        parentSessionId: params.parentSessionId,
        rootRunGroupId: params.runGroupId,
        executorProfileId: resolved.profileId,
        executorKind: resolved.executorKind,
        model: params.model ?? null,
        permissionCeiling: params.permissionCeiling,
        worktreeId,
        environmentId,
        state: 'idle'
      })
      this.emitSessionUpdated(await this.buildSessionSummary(created), 'created')
    } else {
      worktreeId = existingSession.worktreeId ?? null
      const meta = await this.resolveWorktreeMeta(worktreeId)
      worktreePath = meta?.path ?? null
      worktreeBranch = meta?.branch ?? null
    }

    if (params.assertClaimValid && !(await params.assertClaimValid())) {
      await releaseAcquiredWorktree()
      if (!existingSession && childSessionId) {
        await this.updateSessionState(childSessionId, {
          state: 'cancelled',
          activeRunId: null
        }).catch(() => undefined)
      }
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Task '${params.taskId}' dispatch claim lost ownership before workspace admission`
      )
    }

    if (params.outputSchema) {
      this.registerExpectedOutputSchema(
        childSessionId,
        params.outputSchema,
        params.taskId,
        effectiveRunId
      )
    } else {
      this.clearExpectedOutputSchema(childSessionId)
      this.latestSessionOutput.delete(childSessionId)
    }
    this.rememberRunOwner(effectiveRunId, childSessionId)

    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: resolved.profileId,
          sessionId: childSessionId,
          taskId: params.taskId,
          runGroupId: params.runGroupId
        }
      },
      resolved.profileId
    )

    const taskCwd = worktreePath ?? params.cwd ?? null
    if (taskCwd) {
      this.sessionCwdCache.set(childSessionId, taskCwd)
    }

    const dispatch = await this.adapter.dispatchSession({
      sessionId: childSessionId,
      taskId: params.taskId,
      runId: effectiveRunId,
      runGroupId: params.runGroupId,
      executorProfileId: resolved.profileId,
      invokeOptions,
      model: params.model ?? null,
      prompt: params.prompt,
      mode: 'auto',
      permissionCeiling: params.permissionCeiling,
      cwd: taskCwd,
      worktreeId,
      worktreePath,
      upstreamTasks: params.upstreamTasks,
      outputSchema: params.outputSchema ?? null,
      hopDepth: params.hopDepth,
      dispatchKind: 'task'
    })

    const resolvedRunId = dispatch.runId ?? effectiveRunId
    this.rememberRunOwner(resolvedRunId, childSessionId)
    if (params.outputSchema) {
      const pending = this.pendingOutputSchemas.get(childSessionId)
      if (pending) pending.runId = resolvedRunId
    }

    const updated = await this.store.updateSessionMetadata(childSessionId, {
      state: 'working',
      activeRunId: dispatch.runId ?? null
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }

    return {
      childSessionId,
      runId: dispatch.runId ?? null,
      worktreeId,
      worktreePath,
      worktreeBranch
    }
  }

  /**
   * Internal helper used by `TaskDagEngine` to deliver a Reactive Wakeup / Invocation Continuation
   * or human answer to a session with Main-only scheduler authority.
   */
  async dispatchControlPlaneContinuation(params: {
    targetSessionId: string
    runGroupId: string
    prompt: string
    taskId?: string | null
    runId?: string | null
    upstreamTasks?: OrchestrationUpstreamTaskResult[]
    dispatchKind: 'continuation_wakeup' | 'human_answer'
  }): Promise<SessionDispatchResult> {
    const target = await this.store.getSessionRecord(params.targetSessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Target session '${params.targetSessionId}' not found for continuation`
      )
    }

    const resolved = await this.resolveExplicitExecutor(
      target.executorProfileId,
      target.environmentId
    )
    const worktreeMeta = await this.resolveWorktreeMeta(target.worktreeId)
    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: resolved.profileId,
          sessionId: target.sessionId,
          runGroupId: params.runGroupId,
          ...(params.taskId ? { taskId: params.taskId } : {})
        }
      },
      resolved.profileId
    )

    const mode: OrchestrationSendMode =
      target.state === 'working' && resolved.descriptor?.supportsSteer ? 'steer' : 'auto'

    const dispatch = await this.adapter.dispatchSession({
      sessionId: target.sessionId,
      taskId: params.taskId ?? null,
      ...(params.runId ? { runId: params.runId } : {}),
      runGroupId: params.runGroupId,
      executorProfileId: resolved.profileId,
      invokeOptions,
      model: target.model,
      prompt: params.prompt,
      mode,
      permissionCeiling: target.permissionCeiling,
      cwd:
        worktreeMeta?.path ??
        this.sessionCwdCache.get(target.sessionId) ??
        (target.parentSessionId ? this.sessionCwdCache.get(target.parentSessionId) : undefined) ??
        null,
      worktreeId: target.worktreeId,
      worktreePath: worktreeMeta?.path ?? null,
      upstreamTasks: params.upstreamTasks,
      hopDepth: 0,
      dispatchKind: params.dispatchKind
    })

    const nextRunId = dispatch.runId ?? target.activeRunId
    this.rememberRunOwner(nextRunId, target.sessionId)
    if (params.dispatchKind === 'continuation_wakeup' && mode !== 'steer') {
      this.clearSessionLatestOutput(target.sessionId, nextRunId)
    } else if (params.dispatchKind === 'human_answer' && nextRunId) {
      const pending = this.pendingOutputSchemas.get(target.sessionId)
      if (pending) pending.runId = nextRunId
    }

    const updated = await this.store.updateSessionMetadata(target.sessionId, {
      state: 'working',
      activeRunId: nextRunId
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }

    return dispatch
  }

  async listSessions(
    caller: OrchestrationCallerContext,
    request?: OrchestrationListSessionsRequest
  ): Promise<OrchestrationListSessionsResult> {
    const callerSession = caller.sessionId
      ? await this.store.getSessionRecord(caller.sessionId)
      : null
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const requestedEnv = request?.environmentId?.trim()
    // Environment isolation boundary: `allProjects: true` widens project scope ONLY and MUST NEVER
    // widen `environmentId`. Fail closed if a scoped caller asks for a foreign environment.
    if (callerEnv && requestedEnv && requestedEnv !== callerEnv) {
      return { sessions: [], tasks: [], nextCursor: null }
    }
    const scopedRequest: OrchestrationListSessionsRequest = {
      ...(request ?? {}),
      ...(callerEnv ? { environmentId: callerEnv } : {})
    }
    if (request?.allProjects === true) {
      delete scopedRequest.projectId
    } else if (request?.projectId === undefined && caller.kind === 'session') {
      scopedRequest.projectId = callerSession?.projectId ?? null
    }
    const normalizedTitleNeedle = scopedRequest.titleContains?.trim().toLocaleLowerCase() || ''
    delete scopedRequest.titleContains
    const rawCursor = typeof scopedRequest.cursor === 'string' ? scopedRequest.cursor.trim() : ''
    delete scopedRequest.cursor
    const secrets = this.getSecrets()
    const redactSessions = (
      sessions: OrchestrationSessionSummary[]
    ): OrchestrationSessionSummary[] =>
      sessions.map((session) => ({
        ...session,
        title: redactOrchestrationText(session.title, secrets).text,
        worktreeBranch: session.worktreeBranch
          ? redactOrchestrationText(session.worktreeBranch, secrets).text
          : null
      }))
    const canSee = (session: StoredOrchestrationSession): boolean =>
      this.canAccessSession(session, caller)
    // Filter `titleContains` in-memory AFTER redaction so probing raw secret substrings in
    // titles never acts as a secret oracle (and Unicode case-folding stays consistent).
    const matchesTitle = (session: StoredOrchestrationSession): boolean => {
      if (!normalizedTitleNeedle) return true
      return redactOrchestrationText(session.title, secrets)
        .text.toLocaleLowerCase()
        .includes(normalizedTitleNeedle)
    }

    const allowedPermissionCeilings = SESSION_PERMISSION_LEVELS.filter(
      (level) => comparePermissionLevel(level, caller.permissionCeiling) <= 0
    )

    const requestedLimit =
      typeof scopedRequest.limit === 'number' &&
      Number.isFinite(scopedRequest.limit) &&
      scopedRequest.limit > 0
        ? Math.min(500, Math.floor(scopedRequest.limit))
        : 100

    const hasSessionNarrowingFilter =
      scopedRequest.role !== undefined ||
      scopedRequest.includeSubagents === false ||
      Boolean(normalizedTitleNeedle) ||
      scopedRequest.status !== undefined ||
      Boolean(scopedRequest.rootRunGroupId) ||
      Boolean(scopedRequest.parentSessionId)

    const resolveTaskVisibleIds = async (
      fallbackVisibleRecords?: readonly StoredOrchestrationSession[]
    ): Promise<Set<string>> => {
      if (!hasSessionNarrowingFilter && fallbackVisibleRecords !== undefined) {
        return new Set(fallbackVisibleRecords.map((record) => record.sessionId))
      }
      // Task visibility depends strictly on project + environment + caller permission ceiling,
      // NOT on role/includeSubagents/titleContains/status display filters (otherwise listing with
      // `includeSubagents: false` or `role: 'lead'` would hide the lead's delegated worker tasks).
      const scopeRecords = await this.store.listSessionRecords({
        ...(scopedRequest.projectId !== undefined ? { projectId: scopedRequest.projectId } : {}),
        ...(scopedRequest.environmentId ? { environmentId: scopedRequest.environmentId } : {}),
        allowedPermissionCeilings,
        includeSubagents: true,
        status: undefined,
        unbounded: true
      })
      return new Set(scopeRecords.filter(canSee).map((record) => record.sessionId))
    }

    const fetchTasks = async (fallbackVisibleRecords?: readonly StoredOrchestrationSession[]) => {
      const taskVisibleIds = await resolveTaskVisibleIds(fallbackVisibleRecords)
      return await this.store.listVisibleTasks({
        ...(scopedRequest.rootRunGroupId ? { runGroupId: scopedRequest.rootRunGroupId } : {}),
        ...(scopedRequest.parentSessionId
          ? { parentSessionId: scopedRequest.parentSessionId }
          : {}),
        visibleSessionIds: taskVisibleIds,
        limit: requestedLimit
      })
    }

    const requestedStatus = scopedRequest.status
    const needsProjectedStatusFilter =
      requestedStatus === 'working' ||
      requestedStatus === 'waiting_human' ||
      requestedStatus === 'completed' ||
      requestedStatus === 'handed_off'

    const cursorScopeKey = JSON.stringify({
      callerKind: caller.kind,
      callerSessionId: caller.sessionId ?? null,
      callerEnv: callerEnv ?? null,
      callerCeiling: caller.permissionCeiling,
      projectId: scopedRequest.projectId === undefined ? '__ALL__' : scopedRequest.projectId,
      allProjects: request?.allProjects === true,
      titleContains: normalizedTitleNeedle,
      includeSubagents: scopedRequest.includeSubagents ?? null,
      rootRunGroupId: scopedRequest.rootRunGroupId ?? null,
      parentSessionId: scopedRequest.parentSessionId ?? null,
      status: requestedStatus ?? null,
      role: scopedRequest.role ?? null,
      environmentId: scopedRequest.environmentId ?? null,
      settled: scopedRequest.settled ?? null,
      snoozed: scopedRequest.snoozed ?? null,
      includeArchived: scopedRequest.includeArchived === true
    })

    // Stable continuation cursor: snapshot cursors (`sl1:<id>:<idx>`) freeze the page order
    // across updates so a session moving ahead in `updatedAt` between page 1 and page 2 neither
    // duplicates prior items nor gets skipped, while validating scope/filter parity.
    let keysetAfter: { updatedAt: number; sessionId: string } | null = null
    if (rawCursor) {
      const snapshotMatch = /^sl1:([a-f0-9-]+):(\d+)$/.exec(rawCursor)
      if (snapshotMatch) {
        this.pruneListSnapshots()
        const snapshotId = snapshotMatch[1]!
        const startIndex = Number.parseInt(snapshotMatch[2]!, 10)
        const snapshot = this.listSessionSnapshots.get(snapshotId)
        if (!snapshot) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            'Session list cursor is invalid or expired'
          )
        }
        if (snapshot.scopeKey !== cursorScopeKey) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            'Session list cursor does not match the current scope or filters'
          )
        }
        snapshot.createdAt = this.clock.now()

        const ensureMatchedUpTo = async (needed: number): Promise<void> => {
          const chunkSize = 50
          while (snapshot.matchedIds.length < needed && snapshot.remainingIds.length > 0) {
            const chunkIds = snapshot.remainingIds.splice(0, chunkSize)
            const byId = await this.store.getSessionRecordsByIds(chunkIds)
            const orderedRecords = chunkIds
              .map((id) => byId.get(id))
              .filter(
                (record): record is StoredOrchestrationSession =>
                  Boolean(record) && canSee(record!) && matchesTitle(record!)
              )
            if (orderedRecords.length === 0) continue
            const summaries = await this.buildSessionSummariesBatch(orderedRecords)
            for (const summary of summaries) {
              if (!requestedStatus || summary.state === requestedStatus) {
                snapshot.matchedIds.push(summary.sessionId)
              }
            }
          }
        }

        const collectPage = async (): Promise<{
          page: OrchestrationSessionSummary[]
          hasMore: boolean
          nextIndex: number
        }> => {
          const collected: OrchestrationSessionSummary[] = []
          let scanPos = startIndex
          while (collected.length < requestedLimit) {
            await ensureMatchedUpTo(scanPos + (requestedLimit - collected.length) + 1)
            if (scanPos >= snapshot.matchedIds.length) break
            const batchIds = snapshot.matchedIds.slice(
              scanPos,
              scanPos + (requestedLimit - collected.length)
            )
            scanPos += batchIds.length
            const byId = await this.store.getSessionRecordsByIds(batchIds)
            const liveRecords = batchIds
              .map((id) => byId.get(id))
              .filter(
                (record): record is StoredOrchestrationSession => Boolean(record) && canSee(record!)
              )
            if (liveRecords.length === 0) continue
            const summaries = await this.buildSessionSummariesBatch(liveRecords)
            collected.push(...summaries)
          }
          await ensureMatchedUpTo(scanPos + 1)
          return {
            page: collected,
            hasMore: scanPos < snapshot.matchedIds.length,
            nextIndex: scanPos
          }
        }

        const [{ page, hasMore, nextIndex }, tasks] = await Promise.all([
          collectPage(),
          fetchTasks()
        ])
        return {
          sessions: redactSessions(page),
          tasks,
          nextCursor: hasMore ? `sl1:${snapshotId}:${nextIndex}` : null
        }
      }

      const keysetMatch = /^sk1:(\d+):(.+)$/.exec(rawCursor)
      if (keysetMatch) {
        keysetAfter = {
          updatedAt: Number.parseInt(keysetMatch[1]!, 10),
          sessionId: keysetMatch[2]!
        }
      } else {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Invalid session list cursor'
        )
      }
    }

    const applyKeysetFilter = (
      records: readonly StoredOrchestrationSession[]
    ): StoredOrchestrationSession[] => {
      if (!keysetAfter) return [...records]
      const { updatedAt, sessionId } = keysetAfter
      return records.filter(
        (record) =>
          record.updatedAt < updatedAt ||
          (record.updatedAt === updatedAt && record.sessionId > sessionId)
      )
    }

    if (!needsProjectedStatusFilter) {
      const sessionRecords = await this.store.listSessionRecords({
        ...scopedRequest,
        allowedPermissionCeilings,
        limit: undefined,
        offset: undefined,
        unbounded: true
      })
      const visibleRecords = sessionRecords
        .filter((record) => canSee(record) && matchesTitle(record))
        .sort(compareSessionRecords)
      const candidateRecords = applyKeysetFilter(visibleRecords)
      const [tasks, allSessions] = await Promise.all([
        fetchTasks(visibleRecords),
        this.buildSessionSummariesBatch(candidateRecords)
      ])
      const filteredSessions = requestedStatus
        ? allSessions.filter((session) => session.state === requestedStatus)
        : allSessions
      const page = filteredSessions.slice(0, requestedLimit)
      const hasMore = page.length < filteredSessions.length
      const nextCursor = hasMore
        ? `sl1:${this.createListSnapshot(
            cursorScopeKey,
            filteredSessions.map((session) => session.sessionId),
            []
          )}:${page.length}`
        : null
      return {
        sessions: redactSessions(page),
        tasks,
        nextCursor
      }
    }

    // Projected states (`working` from active task, `waiting_human` from pending inbox,
    // `completed` from terminal child task on an idle workspace, `handed_off` from live
    // handoff state) cannot be pre-filtered in SQL. Capture a single consistent SQLite snapshot,
    // filter by ceiling/environment/redacted title, batch-project chunks until `limit + 1`
    // matches are collected, and persist remaining candidate IDs in the scoped snapshot cursor.
    const snapshotRecords = await this.store.listSessionRecords({
      ...scopedRequest,
      allowedPermissionCeilings,
      status: undefined,
      unbounded: true
    })
    const visibleSnapshot = snapshotRecords
      .filter((record) => canSee(record) && matchesTitle(record))
      .sort(compareSessionRecords)
    const candidateSnapshot = applyKeysetFilter(visibleSnapshot)
    const targetMatchCount = requestedLimit + 1
    const scanProjectedSessions = async (): Promise<{
      matched: OrchestrationSessionSummary[]
      remainingIds: string[]
    }> => {
      const matched: OrchestrationSessionSummary[] = []
      const chunkSize = 50
      let consumed = 0
      for (
        let i = 0;
        i < candidateSnapshot.length && matched.length < targetMatchCount;
        i += chunkSize
      ) {
        const chunk = candidateSnapshot.slice(i, i + chunkSize)
        const summaries = await this.buildSessionSummariesBatch(chunk)
        for (let j = 0; j < summaries.length; j += 1) {
          consumed = i + j + 1
          const summary = summaries[j]!
          if (summary.state === requestedStatus) {
            matched.push(summary)
            if (matched.length >= targetMatchCount) break
          }
        }
      }
      return {
        matched,
        remainingIds: candidateSnapshot.slice(consumed).map((record) => record.sessionId)
      }
    }

    const [{ matched: matchedSessions, remainingIds }, tasks] = await Promise.all([
      scanProjectedSessions(),
      fetchTasks(visibleSnapshot)
    ])
    const page = matchedSessions.slice(0, requestedLimit)
    const hasMore = matchedSessions.length > page.length
    const nextCursor = hasMore
      ? `sl1:${this.createListSnapshot(
          cursorScopeKey,
          matchedSessions.map((session) => session.sessionId),
          remainingIds
        )}:${page.length}`
      : null
    return {
      sessions: redactSessions(page),
      tasks,
      nextCursor
    }
  }

  async listProjects(
    caller?: OrchestrationCallerContext
  ): Promise<OrchestrationListProjectsResult> {
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const secrets = this.getSecrets()
    const [rawProjects, sessionRecords] = await Promise.all([
      this.store.listProjects(),
      this.store.listSessionRecords({
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents: true,
        unbounded: true
      })
    ])
    const visibleRecords = caller
      ? sessionRecords.filter((record) => this.canAccessSession(record, caller))
      : sessionRecords
    const summaries = await this.buildSessionSummariesBatch(visibleRecords)
    const activeCountByProjectId = new Map<string, number>()
    const visibleProjectIds = new Set<string>()
    for (const summary of summaries) {
      if (!summary.projectId) continue
      visibleProjectIds.add(summary.projectId)
      if (summary.state === 'working' || summary.state === 'waiting_human') {
        activeCountByProjectId.set(
          summary.projectId,
          (activeCountByProjectId.get(summary.projectId) ?? 0) + 1
        )
      }
    }
    // Non-local environments only see projects that have visible sessions in that environment so
    // remote tokens never enumerate unrelated local host project paths.
    const scopedProjects =
      callerEnv && callerEnv !== 'local'
        ? rawProjects.filter((project) => visibleProjectIds.has(project.id))
        : rawProjects
    return {
      projects: scopedProjects.map((project) => ({
        id: project.id,
        name: redactOrchestrationText(project.name, secrets).text,
        rootPath: redactOrchestrationText(project.rootPath, secrets).text,
        activeSessionCount: activeCountByProjectId.get(project.id) ?? 0
      }))
    }
  }

  async searchSessions(
    caller: OrchestrationCallerContext,
    request: OrchestrationSearchSessionsRequest
  ): Promise<OrchestrationSearchSessionsResult> {
    const callerSession = caller.sessionId
      ? await this.store.getSessionRecord(caller.sessionId)
      : null
    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const projectId =
      request.allProjects === true
        ? undefined
        : request.projectId !== undefined
          ? request.projectId
          : caller.kind === 'session'
            ? (callerSession?.projectId ?? null)
            : undefined
    const includeSubagents = request.includeSubagents === true
    const targetLimit = Math.min(50, Math.max(1, Math.floor(request.limit ?? 50)))
    const normalizedQuery = request.query.trim().toLocaleLowerCase()
    if (!normalizedQuery) {
      return { sessions: [] }
    }
    const allowedPermissionCeilings = SESSION_PERMISSION_LEVELS.filter(
      (level) => comparePermissionLevel(level, caller.permissionCeiling) <= 0
    )
    if (allowedPermissionCeilings.length === 0) {
      return { sessions: [] }
    }
    const canSee = (record: StoredOrchestrationSession): boolean =>
      this.canAccessSession(record, caller)
    const secrets = this.getSecrets()
    const allProjects = await this.store.listProjects()
    const redactedProjectNameById = new Map<string, string>()
    for (const project of allProjects) {
      redactedProjectNameById.set(project.id, redactOrchestrationText(project.name, secrets).text)
    }

    const scanBudget = this.maxSearchCandidateScan
    const matchedSessions: OrchestrationSessionSummary[] = []
    const matchedIds = new Set<string>()
    const seenIds = new Set<string>()
    const pendingMessageCandidates: OrchestrationSessionSummary[] = []
    let scannedCount = 0
    let truncated = false

    const evaluateBatchMetadata = async (
      rawBatch: readonly StoredOrchestrationSession[]
    ): Promise<void> => {
      const freshVisible: StoredOrchestrationSession[] = []
      for (const record of rawBatch) {
        if (seenIds.has(record.sessionId)) continue
        seenIds.add(record.sessionId)
        if (!canSee(record)) continue
        freshVisible.push(record)
      }
      if (freshVisible.length === 0) return

      const recordById = new Map(freshVisible.map((record) => [record.sessionId, record]))
      const summaries = await this.buildSessionSummariesBatch(freshVisible)
      for (const summary of summaries) {
        const redactedTitle = redactOrchestrationText(summary.title, secrets).text
        const redactedBranch = summary.worktreeBranch
          ? redactOrchestrationText(summary.worktreeBranch, secrets).text
          : null
        const record = recordById.get(summary.sessionId)
        const redactedProjectName = record?.projectName
          ? redactOrchestrationText(record.projectName, secrets).text
          : summary.projectId
            ? (redactedProjectNameById.get(summary.projectId) ?? null)
            : null
        const redactedSummary: OrchestrationSessionSummary = {
          ...summary,
          title: redactedTitle,
          worktreeBranch: redactedBranch
        }
        const titleMatches = redactedTitle.toLocaleLowerCase().includes(normalizedQuery)
        const branchMatches = redactedBranch?.toLocaleLowerCase().includes(normalizedQuery) ?? false
        const projectMatches =
          redactedProjectName?.toLocaleLowerCase().includes(normalizedQuery) ?? false
        if (titleMatches || branchMatches || projectMatches) {
          if (!matchedIds.has(summary.sessionId)) {
            matchedIds.add(summary.sessionId)
            matchedSessions.push(redactedSummary)
            if (matchedSessions.length >= targetLimit) break
          }
        } else {
          pendingMessageCandidates.push(redactedSummary)
        }
      }
    }

    const messageBatchSize = 16
    const scanPendingMessages = async (): Promise<void> => {
      while (pendingMessageCandidates.length > 0 && matchedSessions.length < targetLimit) {
        const batch = pendingMessageCandidates.splice(0, messageBatchSize)
        const batchResults = await Promise.all(
          batch.map(async (candidate) => {
            const messages = await this.store.listConversationMessages(candidate.sessionId, {
              limitRecent: 200
            })
            return {
              candidate,
              matched: messages.some((message) =>
                redactOrchestrationText(message.content, secrets)
                  .text.toLocaleLowerCase()
                  .includes(normalizedQuery)
              )
            }
          })
        )
        for (const result of batchResults) {
          if (result.matched && !matchedIds.has(result.candidate.sessionId)) {
            matchedIds.add(result.candidate.sessionId)
            matchedSessions.push(result.candidate)
            if (matchedSessions.length >= targetLimit) break
          }
        }
      }
    }

    // Stage 1: Page SQL title/project candidates with visibility (`environmentId` + `permissionCeiling`)
    // applied BEFORE SQL `LIMIT` so higher-ceiling or foreign-environment matches never crowd out visible ones.
    const sqlSearchChunkSize = Math.max(50, targetLimit)
    let searchOffset = 0
    while (matchedSessions.length < targetLimit && scannedCount < scanBudget) {
      const remainingBudget = scanBudget - scannedCount
      const fetchLimit = Math.min(sqlSearchChunkSize, remainingBudget)
      const batch = await this.store.searchSessionRecords(request.query, {
        projectId,
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents,
        allowedPermissionCeilings,
        limit: fetchLimit + 1,
        offset: searchOffset
      })
      const hasMoreInStage1 = batch.length > fetchLimit
      const pageBatch = hasMoreInStage1 ? batch.slice(0, fetchLimit) : batch
      if (pageBatch.length === 0) break
      scannedCount += pageBatch.length
      searchOffset += pageBatch.length
      await evaluateBatchMetadata(pageBatch)
      if (!hasMoreInStage1) break
      if (scannedCount >= scanBudget && matchedSessions.length < targetLimit) {
        truncated = true
      }
    }

    // Stage 2: Page scoped active candidates in chunks for `worktreeBranch` & recent message matches
    // until `targetLimit` redacted matches are found or the bounded scan budget is exhausted.
    const candidateChunkSize = 100
    let listOffset = 0
    while (matchedSessions.length < targetLimit && scannedCount < scanBudget) {
      const remainingBudget = scanBudget - scannedCount
      const fetchLimit = Math.min(candidateChunkSize, remainingBudget)
      const batch = await this.store.listSessionRecords({
        projectId,
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents,
        allowedPermissionCeilings,
        limit: fetchLimit + 1,
        offset: listOffset,
        statuses: ['idle', 'running', 'pending_approval', 'working', 'waiting_human']
      })
      const hasMoreInStage2 = batch.length > fetchLimit
      const pageBatch = hasMoreInStage2 ? batch.slice(0, fetchLimit) : batch
      if (pageBatch.length === 0) break
      listOffset += pageBatch.length

      const unseenInBatch = pageBatch.filter((record) => !seenIds.has(record.sessionId))
      scannedCount += unseenInBatch.length
      await evaluateBatchMetadata(unseenInBatch)
      if (matchedSessions.length >= targetLimit) break
      await scanPendingMessages()
      if (!hasMoreInStage2) break
      if (scannedCount >= scanBudget && matchedSessions.length < targetLimit) {
        truncated = true
      }
    }

    if (matchedSessions.length < targetLimit && pendingMessageCandidates.length > 0) {
      await scanPendingMessages()
    }

    if (!truncated && matchedSessions.length < targetLimit && scannedCount >= scanBudget) {
      const probe = await this.store.listSessionRecords({
        projectId,
        ...(callerEnv ? { environmentId: callerEnv } : {}),
        includeSubagents,
        allowedPermissionCeilings,
        limit: 1,
        offset: listOffset,
        statuses: ['idle', 'running', 'pending_approval', 'working', 'waiting_human']
      })
      if (probe.some((record) => !seenIds.has(record.sessionId))) {
        truncated = true
      }
    }

    return {
      sessions: matchedSessions.slice(0, targetLimit),
      ...(truncated ? { truncated: true } : {})
    }
  }

  async readSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationReadSessionRequest
  ): Promise<OrchestrationReadSessionResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required'
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' read`)

    const view: 'messages' | 'activity' = request.view === 'activity' ? 'activity' : 'messages'
    let rawContent: string

    if (this.adapter.readSessionContent) {
      rawContent = await this.adapter.readSessionContent(sessionId, view)
      if (request.newestFirst) rawContent = reverseSessionContent(rawContent, view)
    } else if (view === 'messages') {
      let messages = await this.store.listConversationMessages(sessionId)
      if (request.newestFirst) messages = messages.reverse()
      rawContent = messages.map((msg) => `[#${msg.seq} ${msg.role}] ${msg.content}`).join('\n\n')
    } else {
      const [tasks, inbox] = await Promise.all([
        this.store.listTasks({ childSessionId: sessionId, limit: 100 }),
        this.store.listInboxItems({ sessionId, limit: 100 })
      ])
      const orderedTasks = request.newestFirst ? [...tasks].reverse() : tasks
      const orderedInbox = [...inbox.items].sort((a, b) => {
        const cmp = request.newestFirst ? b.createdAt - a.createdAt : a.createdAt - b.createdAt
        return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
      })
      rawContent = JSON.stringify(
        {
          sessionId,
          state: session.state,
          tasks: orderedTasks.map((t) => ({
            id: t.id,
            status: t.status,
            summary: t.summary,
            artifactIds: t.artifactIds
          })),
          inbox: orderedInbox.map((item) => ({
            id: item.id,
            kind: item.kind,
            status: item.status
          }))
        },
        null,
        2
      )
    }

    const redacted = redactOrchestrationText(rawContent, this.getSecrets()).text
    const requestedMaxChars =
      typeof request.maxChars === 'number' &&
      Number.isFinite(request.maxChars) &&
      request.maxChars > 0
        ? Math.floor(request.maxChars)
        : ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
    const boundedMaxChars = Math.min(
      requestedMaxChars,
      ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
    )
    const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
    const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff
    const alignEndBoundary = (pos: number): number => {
      const clamped = Math.max(0, Math.min(redacted.length, Math.floor(pos)))
      if (
        clamped > 0 &&
        clamped < redacted.length &&
        isLowSurrogate(redacted.charCodeAt(clamped)) &&
        isHighSurrogate(redacted.charCodeAt(clamped - 1))
      ) {
        return clamped - 1
      }
      return clamped
    }
    const alignStartBoundary = (pos: number, maxEnd: number): number => {
      const clamped = Math.max(0, Math.min(maxEnd, Math.floor(pos)))
      if (
        clamped > 0 &&
        clamped < maxEnd &&
        isLowSurrogate(redacted.charCodeAt(clamped)) &&
        isHighSurrogate(redacted.charCodeAt(clamped - 1))
      ) {
        return clamped + 1 < maxEnd ? clamped + 1 : clamped - 1
      }
      return clamped
    }

    const rawCursor = typeof request.cursor === 'string' ? request.cursor.trim() : ''
    const beforeCursorMatch = /^before:(\d+)$/.exec(rawCursor)
    const windowCursorMatch = /^window:(\d+):(\d+)$/.exec(rawCursor)
    const isBackwardMode =
      Boolean(beforeCursorMatch) ||
      (!rawCursor && request.beforePosition !== undefined && request.afterPosition === undefined)
    const isBoundedWindowMode =
      Boolean(windowCursorMatch) ||
      (!beforeCursorMatch &&
        request.beforePosition !== undefined &&
        (request.afterPosition !== undefined || rawCursor.length > 0))

    if (isBackwardMode) {
      const rawEnd = beforeCursorMatch
        ? Number.parseInt(beforeCursorMatch[1]!, 10)
        : request.beforePosition!
      const end = alignEndBoundary(rawEnd)
      const maxBytes = ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
      const minStart = Math.max(0, end - boundedMaxChars)
      let start = end
      let utf8Bytes = 0

      // Linear O(n) backward accumulation of UTF-8 byte length and UTF-16 code unit widths
      // while preserving surrogate pairs cleanly.
      while (start > minStart) {
        let step = 1
        let charBytes: number
        const code = redacted.charCodeAt(start - 1)
        if (
          isLowSurrogate(code) &&
          start - 2 >= 0 &&
          isHighSurrogate(redacted.charCodeAt(start - 2))
        ) {
          step = 2
          charBytes = 4
        } else if (code <= 0x7f) {
          charBytes = 1
        } else if (code <= 0x7ff) {
          charBytes = 2
        } else {
          charBytes = 3
        }

        if (start - step < minStart) {
          break
        }
        if (utf8Bytes + charBytes > maxBytes) {
          break
        }
        utf8Bytes += charBytes
        start -= step
      }

      // Guarantee backward progress when a single 2-unit surrogate pair exceeds maxChars=1.
      if (start === end && end > 0) {
        const code = redacted.charCodeAt(end - 1)
        const step =
          isLowSurrogate(code) && end - 2 >= 0 && isHighSurrogate(redacted.charCodeAt(end - 2))
            ? 2
            : 1
        start = end - step
      }

      return {
        sessionId,
        view,
        content: redacted.slice(start, end),
        nextCursor: start > 0 ? `before:${start}` : null,
        truncated: start > 0 || end < redacted.length,
        totalChars: redacted.length
      }
    }

    if (isBoundedWindowMode) {
      const rawWinEnd = windowCursorMatch
        ? Number.parseInt(windowCursorMatch[2]!, 10)
        : request.beforePosition!
      const rawWinStart = windowCursorMatch
        ? Number.parseInt(windowCursorMatch[1]!, 10)
        : rawCursor
          ? Number.parseInt(rawCursor, 10)
          : request.afterPosition!
      const winEnd = alignEndBoundary(rawWinEnd)
      const winStart = alignStartBoundary(Number.isFinite(rawWinStart) ? rawWinStart : 0, winEnd)
      const windowSlice = redacted.slice(winStart, winEnd)
      const bounded = sliceBoundedUtf16(
        windowSlice,
        0,
        boundedMaxChars,
        ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
      )
      return {
        sessionId,
        view,
        content: bounded.content,
        nextCursor:
          bounded.nextOffset !== null ? `window:${winStart + bounded.nextOffset}:${winEnd}` : null,
        truncated: winStart > 0 || winEnd < redacted.length || bounded.truncated,
        totalChars: redacted.length
      }
    }

    const parsedCursor = rawCursor ? Number.parseInt(rawCursor, 10) : (request.afterPosition ?? 0)
    const slice = sliceBoundedUtf16(
      redacted,
      Number.isFinite(parsedCursor) ? parsedCursor : 0,
      boundedMaxChars,
      ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
    )

    return {
      sessionId,
      view,
      content: slice.content,
      nextCursor: slice.nextOffset !== null ? String(slice.nextOffset) : null,
      truncated: slice.truncated,
      totalChars: slice.totalChars
    }
  }

  async waitSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationWaitSessionRequest,
    signal?: AbortSignal
  ): Promise<OrchestrationWaitSessionResult> {
    const throwIfAborted = (): void => {
      if (signal?.aborted) {
        throw new DOMException('The wait was aborted', 'AbortError')
      }
    }
    const awaitWithAbort = async <T>(promise: Promise<T>): Promise<T> => {
      throwIfAborted()
      if (!signal) return await promise
      return await new Promise<T>((resolve, reject) => {
        const onAbort = (): void => {
          reject(new DOMException('The wait was aborted', 'AbortError'))
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
        promise.then(
          (value) => {
            signal.removeEventListener('abort', onAbort)
            if (signal.aborted) {
              onAbort()
              return
            }
            resolve(value)
          },
          (error) => {
            signal.removeEventListener('abort', onAbort)
            reject(error)
          }
        )
      })
    }

    throwIfAborted()
    const sessionId = request.sessionId.trim()
    const session = await awaitWithAbort(this.store.getSessionRecord(sessionId))
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' wait`)
    const explicitRunId = request.runId?.trim() || null
    if (session.activeRunId) {
      this.rememberRunOwner(session.activeRunId, sessionId)
    }
    let observedRunId: string | null = explicitRunId ?? session.activeRunId
    const timeoutMs = Math.min(30000, Math.max(0, Math.floor(request.timeoutMs ?? 30000)))
    const startedAt = this.clock.now()

    const isExplicitRunOwnedByTarget = async (
      runId: string,
      latest: StoredOrchestrationSession | null
    ): Promise<boolean> => {
      const knownOwner = this.runOwnerByRunId.get(runId)
      if (knownOwner !== undefined) {
        return knownOwner === sessionId
      }
      if (latest?.activeRunId === runId) {
        this.rememberRunOwner(runId, sessionId)
        return true
      }
      const childTasks = await awaitWithAbort(
        this.store.listTasks({
          childSessionId: sessionId,
          limit: 50
        })
      )
      if (childTasks.some((task) => task.latestRunId === runId)) {
        this.rememberRunOwner(runId, sessionId)
        return true
      }
      return false
    }

    const isQueued = async (): Promise<boolean> => {
      if (this.adapter.hasQueuedSessionInput) {
        if (await awaitWithAbort(Promise.resolve(this.adapter.hasQueuedSessionInput(sessionId)))) {
          return true
        }
      }
      const tasks = await awaitWithAbort(
        this.store.listTasks({
          childSessionId: sessionId,
          statuses: ['pending', 'ready', 'dispatched'],
          limit: 1
        })
      )
      return tasks.length > 0
    }

    const isProjectedWaitingHuman = async (
      latest: StoredOrchestrationSession | null
    ): Promise<boolean> => {
      if (!latest) return false
      if (latest.state === 'waiting_human') return true
      const summary = await awaitWithAbort(this.buildSessionSummary(latest))
      return summary.state === 'waiting_human'
    }

    const hasWork = async (): Promise<boolean> => {
      throwIfAborted()
      if (
        request.untilOutput &&
        (await awaitWithAbort(this.getSubmittedOutputForSessionDurable(sessionId, explicitRunId)))
          ?.accepted
      ) {
        return false
      }
      const latest = await awaitWithAbort(this.store.getSessionRecord(sessionId))
      if (latest?.activeRunId) {
        this.rememberRunOwner(latest.activeRunId, sessionId)
      }
      if (!explicitRunId && latest?.activeRunId) {
        observedRunId = latest.activeRunId
      }
      if (await isProjectedWaitingHuman(latest)) return false

      if (explicitRunId) {
        if (latest?.state === 'working' && latest.activeRunId === explicitRunId) {
          return true
        }
        const owned = await isExplicitRunOwnedByTarget(explicitRunId, latest)
        if (!owned) return false
        if (this.adapter.isRunActive?.(explicitRunId, sessionId)) {
          return true
        }
        const activeRunTasks = await awaitWithAbort(
          this.store.listTasks({
            childSessionId: sessionId,
            statuses: ['dispatched'],
            limit: 20
          })
        )
        return activeRunTasks.some((task) => task.latestRunId === explicitRunId)
      }

      const liveRunId = latest?.activeRunId ?? null
      if (liveRunId && this.adapter.isRunActive?.(liveRunId, sessionId)) return true
      if (await isQueued()) return true
      if (latest?.state === 'working') return true
      if (request.untilDelegatedWorkSettled === true) {
        const pendingDescendants = await awaitWithAbort(this.countPendingDescendantTasks(sessionId))
        if (pendingDescendants > 0) return true
        if (this.hasParkedWakeupsProbe?.(sessionId)) return true
      }
      return false
    }

    throwIfAborted()
    let active = await hasWork()
    while (active && this.clock.now() - startedAt < timeoutMs) {
      throwIfAborted()
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let abort: () => void
        const wake = () => {
          if (timer !== undefined) clearTimeout(timer)
          this.waiters.delete(wake)
          signal?.removeEventListener('abort', abort)
          resolve()
        }
        abort = () => {
          if (timer !== undefined) clearTimeout(timer)
          this.waiters.delete(wake)
          reject(new DOMException('The wait was aborted', 'AbortError'))
        }
        this.waiters.add(wake)
        signal?.addEventListener('abort', abort, { once: true })
        timer = setTimeout(
          wake,
          Math.min(250, Math.max(1, timeoutMs - (this.clock.now() - startedAt)))
        )
      })
      active = await hasWork()
    }
    throwIfAborted()
    const latest = (await awaitWithAbort(this.store.getSessionRecord(sessionId))) ?? session
    const latestSummary = await awaitWithAbort(this.buildSessionSummary(latest))
    const effectiveState = latestSummary.state
    const waitingHuman = effectiveState === 'waiting_human'
    const output = await awaitWithAbort(
      this.getSubmittedOutputForSessionDurable(sessionId, explicitRunId)
    )
    const settled = !waitingHuman && (!active || Boolean(request.untilOutput && output?.accepted))
    const reportedRunId = explicitRunId ?? latest.activeRunId ?? observedRunId
    const adapterSummary = this.adapter.getLatestAssistantSummary
      ? await awaitWithAbort(this.adapter.getLatestAssistantSummary(sessionId))
      : null
    let summaryRaw = adapterSummary
    if (summaryRaw === null || summaryRaw === undefined) {
      const messages = await awaitWithAbort(this.store.listConversationMessages(sessionId))
      const assistantMessages = messages.filter((message) => message.role === 'assistant')
      const matchedRunMsg = explicitRunId
        ? assistantMessages.filter((message) => message.meta?.runId === explicitRunId).at(-1)
        : undefined
      summaryRaw = (matchedRunMsg ?? assistantMessages.at(-1))?.content ?? null
    }
    throwIfAborted()
    const latestAssistantSummary = summaryRaw
      ? sliceBoundedUtf16(
          redactOrchestrationText(summaryRaw, this.getSecrets()).text,
          0,
          4000,
          4000
        ).content
      : null
    const structuredOutput = output?.accepted
      ? redactOrchestrationValue(output.output, this.getSecrets()).value
      : null
    const delegatedPendingCount =
      request.untilDelegatedWorkSettled === true
        ? await awaitWithAbort(this.countPendingDescendantTasks(sessionId))
        : undefined
    const childTasksForResult = await awaitWithAbort(
      this.store.listTasks({ childSessionId: sessionId, limit: 1 })
    )
    const latestChildTask = childTasksForResult[0] ?? null
    throwIfAborted()
    return {
      settled,
      state: effectiveState,
      runId: reportedRunId,
      latestAssistantSummary,
      structuredOutput,
      resultRun: {
        runId: reportedRunId,
        sessionId,
        state: effectiveState,
        summary: latestAssistantSummary,
        structuredOutput,
        artifactIds: latestChildTask ? [...latestChildTask.artifactIds] : [],
        completedAt: latestChildTask?.completedAt ?? (settled ? latest.updatedAt : null)
      },
      ...(delegatedPendingCount !== undefined ? { delegatedPendingCount } : {}),
      next: waitingHuman
        ? 'Waiting for human or parent guidance. Resume after answering the pending inbox item.'
        : settled
          ? null
          : `Timed out after ${timeoutMs}ms. Call tuff_session_wait again with runId '${reportedRunId ?? ''}'.`
    }
  }

  async configureSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationConfigureSessionRequest
  ): Promise<OrchestrationConfigureSessionResult> {
    const sessionId = request.sessionId?.trim() || caller.sessionId
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required'
      )
    }
    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' configure`)

    // L012 security invariant: providerOptions MUST NEVER escalate beyond session.permissionCeiling.
    if (request.providerOptions !== undefined) {
      if (
        !request.providerOptions ||
        typeof request.providerOptions !== 'object' ||
        Array.isArray(request.providerOptions)
      ) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'providerOptions must be a plain object'
        )
      }
      assertProviderOptionsWithinCeiling(request.providerOptions, session.permissionCeiling)
    }

    if (
      request.interactionMode !== undefined &&
      request.interactionMode !== 'default' &&
      request.interactionMode !== 'plan'
    ) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Invalid interactionMode '${String(request.interactionMode)}'`
      )
    }

    const hasUpdates =
      request.executorProfileId !== undefined ||
      request.model !== undefined ||
      request.reasoningEffort !== undefined ||
      request.interactionMode !== undefined ||
      request.providerOptions !== undefined ||
      request.providerInstanceId !== undefined
    if (!hasUpdates) {
      const summary = await this.buildSessionSummaryForExactRecord(session)
      return {
        session: summary,
        executorProfileId: session.executorProfileId,
        model: session.model,
        reasoningEffort: session.reasoningEffort,
        interactionMode: session.interactionMode,
        providerOptions: session.providerOptions,
        providerInstanceId: session.providerInstanceId,
        permissionCeiling: session.permissionCeiling
      }
    }
    const patch: UpdateOrchestrationSessionPatch = {}
    if (request.executorProfileId !== undefined) {
      const resolved = await this.resolveExplicitExecutor(
        request.executorProfileId,
        session.environmentId
      )
      patch.executorProfileId = resolved.profileId
      patch.executorKind = executorKindForProfile(resolved.profileId)
    }
    if (request.model !== undefined) {
      patch.model = request.model
    }
    if (request.reasoningEffort !== undefined) {
      patch.reasoningEffort = request.reasoningEffort
    }
    if (request.interactionMode !== undefined) {
      patch.interactionMode = request.interactionMode
    }
    if (request.providerOptions !== undefined) {
      patch.providerOptions = { ...request.providerOptions }
    }
    if (request.providerInstanceId !== undefined) {
      patch.providerInstanceId = request.providerInstanceId?.trim() || null
    }
    const updated = await this.store.updateSessionMetadata(sessionId, patch)
    if (!updated) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }

    if (
      this.adapter.configureLiveSession &&
      (request.interactionMode !== undefined ||
        request.providerOptions !== undefined ||
        request.providerInstanceId !== undefined)
    ) {
      await this.adapter.configureLiveSession({
        sessionId,
        interactionMode: updated.interactionMode,
        providerOptions: updated.providerOptions,
        providerInstanceId: updated.providerInstanceId,
        permissionCeiling: updated.permissionCeiling
      })
    }

    const summary = await this.buildSessionSummaryForExactRecord(updated)
    this.emitSessionUpdated(summary, 'updated')
    return {
      session: summary,
      executorProfileId: updated.executorProfileId,
      model: updated.model,
      reasoningEffort: updated.reasoningEffort,
      interactionMode: updated.interactionMode,
      providerOptions: updated.providerOptions,
      providerInstanceId: updated.providerInstanceId,
      permissionCeiling: updated.permissionCeiling
    }
  }

  /**
   * L014: Reclaims a previously terminal-handed-off session back to the Tuff orchestration
   * control plane, syncing incremental terminal transcript entries & advancing watermarks.
   */
  async reclaimFromTerminal(
    caller: OrchestrationCallerContext,
    request: OrchestrationReclaimFromTerminalRequest
  ): Promise<OrchestrationReclaimFromTerminalResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for reclaimFromTerminal'
      )
    }
    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}' reclaim`)

    let importedMessages = 0
    let syncedThroughMessageSeq: number | null = null
    if (this.adapter.reclaimFromTerminal) {
      const reclaimed = await this.adapter.reclaimFromTerminal({
        sessionId,
        kind: session.executorKind,
        force: request.force === true
      })
      importedMessages = reclaimed.importedMessages
      syncedThroughMessageSeq = reclaimed.syncedThroughMessageSeq
    }

    await this.clearSessionHandedOff(sessionId)
    const updated = await this.store.updateSessionMetadata(sessionId, {
      state: 'idle',
      activeRunId: null
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }
    return {
      sessionId,
      reclaimed: true,
      importedMessages,
      syncedThroughMessageSeq,
      state: 'idle'
    }
  }

  async sendSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationSendSessionRequest
  ): Promise<OrchestrationSendSessionResult> {
    const callerKey = caller.sessionId ?? caller.kind
    const clientRequestId = request.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.sendIdempotency.get(`${callerKey}\0${clientRequestId}`)
      if (cached) {
        return { ...cached, deduplicated: true }
      }
    }

    const sessionId = request.sessionId?.trim()
    const message = typeof request.message === 'string' ? request.message.trim() : ''
    if (!sessionId || !message) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId and non-empty message are required'
      )
    }

    const requestedMode =
      request.freshContext === true && request.mode === 'steer' ? 'auto' : (request.mode ?? 'auto')
    if (!VALID_SEND_MODES.has(requestedMode)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Invalid send mode '${String(requestedMode)}'`
      )
    }

    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Target session '${sessionId}' not found`
      )
    }

    // Strict environment isolation + monotonic permission ceiling.
    this.assertSessionAccessible(target, caller, `target session '${sessionId}'`)

    const runGroupId = target.rootRunGroupId ?? caller.runGroupId ?? `rg_${target.sessionId}`

    if (caller.kind === 'human') {
      this.budgetGuard.recordHumanInput(runGroupId)
    } else if (
      caller.kind === 'session' &&
      caller.sessionId &&
      caller.sessionId !== target.sessionId
    ) {
      const pingCheck = this.budgetGuard.checkAndRecordSessionExchange({
        runGroupId,
        fromSessionId: caller.sessionId,
        toSessionId: target.sessionId,
        hasProgress: false
      })
      if (!pingCheck.allowed) {
        await this.humanInbox.createBudgetEscalation({
          sessionId: caller.sessionId,
          payload: {
            runGroupId,
            reason: 'ping_pong',
            currentCount: pingCheck.currentCount,
            limit: pingCheck.limit,
            summary: pingCheck.message ?? 'Ping-pong exchange loop detected'
          }
        })
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.PingPongDetected,
          pingCheck.message ?? 'Ping-pong exchange loop detected'
        )
      }

      const turnCheck = this.budgetGuard.consumeAutoTurn(runGroupId, {
        sessionId: caller.sessionId
      })
      if (!turnCheck.allowed) {
        await this.humanInbox.createBudgetEscalation({
          sessionId: caller.sessionId,
          payload: {
            runGroupId,
            reason: 'auto_turns',
            currentCount: turnCheck.currentCount,
            limit: turnCheck.limit,
            summary: turnCheck.message ?? 'Automated turn budget exceeded'
          }
        })
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.BudgetExceeded,
          turnCheck.message ?? 'Automated turn budget exceeded'
        )
      }
    }

    const resolved = await this.resolveExplicitExecutor(
      target.executorProfileId,
      target.environmentId
    )
    // Fail-closed: if descriptor is absent or does not advertise steering, treat as false.
    const supportsSteer = resolved.descriptor?.supportsSteer === true

    let effectiveMode: OrchestrationSendMode = requestedMode
    if (requestedMode === 'auto') {
      if (target.state === 'working') {
        effectiveMode = supportsSteer ? 'steer' : 'queue'
      } else {
        effectiveMode = 'auto'
      }
    } else if (requestedMode === 'steer' && !supportsSteer) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Executor '${resolved.profileId}' does not support mid-turn steering (supportsSteer=false); use mode='queue' or mode='auto'`
      )
    } else if (requestedMode === 'restart' && target.activeRunId && this.adapter.cancelRun) {
      await this.adapter.cancelRun(target.activeRunId, 'restarted by session_send(mode=restart)')
    }
    if (request.freshContext === true && effectiveMode === 'steer') {
      effectiveMode = 'queue'
    }

    if (request.outputSchema) {
      const activeTasks = await this.store.listTasks({
        childSessionId: target.sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      await this.registerExpectedOutputSchemaDurable(
        target.sessionId,
        request.outputSchema,
        activeTasks[0]?.id ?? null
      )
    } else if (
      effectiveMode !== 'steer' &&
      effectiveMode !== 'queue' &&
      (target.state !== 'working' || requestedMode === 'restart')
    ) {
      // Isolate successor runs that do not declare an outputSchema from stale predecessor output
      // BEFORE dispatching so we never introduce an async DB gap between `dispatchSession` and
      // `updateSessionMetadata({ state: 'working' })` or race with the successor run's own output.
      this.clearExpectedOutputSchema(target.sessionId)
      this.latestSessionOutput.delete(target.sessionId)
      await this.store
        .upsertOutputContract({
          sessionId: target.sessionId,
          runId: null,
          taskId: null,
          schema: {},
          submitted: null,
          accepted: false
        })
        .catch(() => undefined)
    }

    const worktreeMeta = await this.resolveWorktreeMeta(target.worktreeId)
    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: resolved.profileId,
          sessionId: target.sessionId,
          runGroupId
        }
      },
      resolved.profileId
    )

    const preparedAttachments =
      request.attachments && request.attachments.length > 0
        ? await this.validateAndPrepareAttachments(
            target.sessionId,
            resolved.profileId,
            request.attachments
          )
        : null
    const finalPrompt = [message, preparedAttachments?.textSuffix ?? '']
      .filter((part) => part.length > 0)
      .join('\n\n')

    const dispatch = await this.adapter.dispatchSession({
      sessionId: target.sessionId,
      runGroupId,
      executorProfileId: resolved.profileId,
      invokeOptions,
      model: target.model,
      prompt: finalPrompt,
      mode: effectiveMode,
      permissionCeiling: target.permissionCeiling,
      cwd:
        worktreeMeta?.path ??
        this.sessionCwdCache.get(target.sessionId) ??
        (target.parentSessionId ? this.sessionCwdCache.get(target.parentSessionId) : undefined) ??
        null,
      worktreeId: target.worktreeId,
      worktreePath: worktreeMeta?.path ?? null,
      outputSchema: request.outputSchema ?? null,
      freshContext: request.freshContext === true,
      ...(preparedAttachments?.attachments.length
        ? { attachments: preparedAttachments.attachments }
        : {}),
      interactionMode: target.interactionMode,
      providerOptions: target.providerOptions,
      providerInstanceId: target.providerInstanceId,
      hopDepth: caller.hopDepth,
      dispatchKind: 'send'
    })

    const nextRunId = dispatch.runId ?? target.activeRunId
    if (dispatch.runId) {
      this.rememberRunOwner(dispatch.runId, target.sessionId)
    }
    if (request.outputSchema) {
      if (dispatch.mode !== 'queue' && dispatch.runId) {
        const pending = this.pendingOutputSchemas.get(target.sessionId)
        if (pending) pending.runId = dispatch.runId
      }
    } else if (dispatch.mode !== 'steer' && dispatch.mode !== 'queue') {
      // Isolate successor runs that do not declare an outputSchema from stale predecessor output.
      this.clearExpectedOutputSchema(target.sessionId)
      this.latestSessionOutput.delete(target.sessionId)
    }

    const updated = await this.store.updateSessionMetadata(target.sessionId, {
      state: dispatch.accepted ? 'working' : target.state,
      activeRunId: nextRunId
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
    }

    const result: OrchestrationSendSessionResult = {
      sessionId: target.sessionId,
      accepted: dispatch.accepted,
      mode: dispatch.mode,
      runId: dispatch.runId ?? null,
      queueId: dispatch.queueId ?? null,
      deduplicated: false
    }

    if (clientRequestId) {
      rememberBounded(this.sendIdempotency, `${callerKey}\0${clientRequestId}`, result)
    }

    return result
  }

  /**
   * L024: Validates structured JSON output (object OR JSON string <= 200,000 chars) against the
   * durable SQLite `orchestration_output_contracts` / task `outputSchema`.
   * Returns `{ accepted: false, validationErrors }` with exact JSON Pointer paths on mismatch
   * WITHOUT destroying the active contract so retry works across turns and cold restarts.
   */
  async submitOutput(
    caller: OrchestrationCallerContext,
    request: OrchestrationSubmitOutputRequest
  ): Promise<OrchestrationSubmitOutputResult> {
    const sessionId = caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'submitOutput requires an authenticated calling sessionId'
      )
    }

    const pending = this.pendingOutputSchemas.get(sessionId)
    let schema = pending?.schema ?? null
    let taskId = pending?.taskId ?? null
    let contractId: string | undefined
    let contractRunId: string | null = pending?.runId ?? null

    if (!schema) {
      const durable = await this.store
        .getLatestOutputContract(sessionId, caller.runId?.trim() || null)
        .catch(() => null)
      if (durable?.schema && Object.keys(durable.schema).length > 0) {
        schema = durable.schema
        taskId = durable.taskId ?? taskId
        contractId = durable.id
        contractRunId = durable.runId ?? contractRunId
      }
    }

    if (!schema) {
      const tasks = await this.store.listTasks({
        childSessionId: sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      const activeTask = tasks[0]
      if (activeTask?.outputSchema) {
        schema = activeTask.outputSchema
        taskId = activeTask.id
      }
    }

    if (!schema) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `No active outputSchema is registered for session '${sessionId}'`
      )
    }

    // L024: Accept either a parsed JS value or a serialized JSON string (<= 200,000 chars).
    let parsedValue: unknown = request.json
    if (typeof request.json === 'string') {
      if (request.json.length > 200_000) {
        return {
          accepted: false,
          validationErrors: [
            {
              path: '$',
              message: `Structured output JSON string exceeds 200,000 character limit (received ${request.json.length})`
            }
          ]
        }
      }
      try {
        parsedValue = JSON.parse(request.json)
      } catch (error) {
        return {
          accepted: false,
          validationErrors: [
            {
              path: '$',
              message: `Invalid JSON string: ${error instanceof Error ? error.message : String(error)}`
            }
          ]
        }
      }
    }

    const validationErrors = validateJsonSchema(schema, parsedValue)
    if (validationErrors.length > 0) {
      return {
        accepted: false,
        validationErrors
      }
    }

    const currentPending = this.pendingOutputSchemas.get(sessionId)
    const effectiveRunId =
      caller.runId?.trim() ||
      currentPending?.runId ||
      contractRunId ||
      (await this.store.getSessionRecord(sessionId))?.activeRunId ||
      null

    // Persist task output FIRST, then mark durable output contract `accepted: true` BEFORE
    // publishing in-memory acceptance or waking waiters so a task persistence failure NEVER leaks
    // unpersisted output to `waitSession({ untilOutput: true })` (Cluster B Thread 19 invariant).
    if (taskId) {
      await this.store.updateTask(taskId, {
        structuredOutput: parsedValue
      })
    }

    await this.store.upsertOutputContract({
      ...(contractId ? { id: contractId } : {}),
      sessionId,
      runId: effectiveRunId,
      taskId,
      schema,
      submitted: parsedValue,
      accepted: true
    })

    if (currentPending) {
      currentPending.submittedOutput = parsedValue
      currentPending.accepted = true
      if (effectiveRunId) currentPending.runId = effectiveRunId
    } else {
      this.pendingOutputSchemas.set(sessionId, {
        schema,
        taskId,
        runId: effectiveRunId,
        submittedOutput: parsedValue,
        accepted: true
      })
    }

    this.latestSessionOutput.set(sessionId, {
      runId: effectiveRunId,
      output: parsedValue
    })
    if (effectiveRunId) {
      this.rememberRunOwner(effectiveRunId, sessionId)
      rememberBounded(this.acceptedOutputByRunId, effectiveRunId, {
        sessionId,
        output: parsedValue
      })
    }

    for (const wake of this.waiters) wake()

    return { accepted: true }
  }

  /**
   * L023: Delivers a verbatim, redacted mid-turn progress message directly to the Host UI user
   * without ending the active turn or altering session state.
   */
  async sendToUser(
    caller: OrchestrationCallerContext,
    request: OrchestrationSendToUserRequest
  ): Promise<OrchestrationSendToUserResult> {
    const sessionId = caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'sendToUser requires an authenticated caller sessionId'
      )
    }

    const rawMessage = typeof request.message === 'string' ? request.message.trim() : ''
    if (!rawMessage) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sendToUser message must be non-empty'
      )
    }
    if (rawMessage.length > 4_000) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `sendToUser message exceeds 4,000 character limit (received ${rawMessage.length})`
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }

    const scrub = redactOrchestrationText(rawMessage, this.getSecrets())
    const deliveredAt = this.clock.now()
    const appended = await this.store.appendConversationMessage(sessionId, {
      role: 'assistant',
      content: scrub.text,
      status: 'complete',
      meta: {
        orchestrationVerbatimUserMessage: true,
        deliveredAt
      }
    })

    try {
      this.hooks.onUserMessage?.({
        sessionId,
        messageId: appended.id,
        message: scrub.text,
        deliveredAt
      })
    } catch {
      // Broadcast errors must not derail the active turn.
    }

    return {
      sessionId,
      messageId: appended.id,
      deliveredAt,
      redacted: scrub.redacted
    }
  }

  async transferSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationTransferSessionRequest
  ): Promise<OrchestrationTransferSessionResult> {
    const sourceSessionId =
      request.sourceSessionId?.trim() ||
      (request.action === 'status' ? caller.sessionId?.trim() : '')
    if (!sourceSessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sourceSessionId is required'
      )
    }

    const source = await this.store.getSessionRecord(sourceSessionId)
    if (!source) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Source session '${sourceSessionId}' not found`
      )
    }

    this.assertSessionAccessible(source, caller, `source session '${sourceSessionId}'`)

    if (request.action === 'status') {
      const transfers = await this.store.listContextTransfers(source.sessionId, 50)
      return {
        action: 'status',
        sourceSessionId: source.sessionId,
        targetSessionId: source.sessionId,
        transfers
      }
    }

    if (request.action === 'fork') {
      let resolvedCheckpointSeq: number | undefined = request.checkpointSeq
      if (request.sourcePoint) {
        const anchor = await this.store.resolveTransferAnchorSeq(
          source.sessionId,
          request.sourcePoint
        )
        if (anchor.checkpointSeq !== null) {
          resolvedCheckpointSeq = anchor.checkpointSeq
        }
      }

      const newSessionId = `sess_${randomUUID()}`
      const effectiveCeiling = clampPermissionCeiling(
        source.permissionCeiling,
        caller.permissionCeiling
      )

      const created = await this.store.ensureSessionRecord({
        sessionId: newSessionId,
        title: request.title?.trim() || `${source.title} (Fork)`,
        projectId: source.projectId,
        role: source.role === 'lead' ? 'peer' : source.role,
        parentSessionId: source.sessionId,
        rootRunGroupId: source.rootRunGroupId,
        executorProfileId: source.executorProfileId,
        executorKind: source.executorKind,
        model: source.model,
        permissionCeiling: effectiveCeiling,
        worktreeId: null,
        environmentId: source.environmentId,
        state: 'idle',
        interactionMode: source.interactionMode,
        providerOptions: source.providerOptions,
        providerInstanceId: source.providerInstanceId
      })

      const transferredMessageCount = await this.store.copyConversationMessagesForFork(
        source.sessionId,
        newSessionId,
        resolvedCheckpointSeq
      )

      const transferRecord = await this.store.recordContextTransfer({
        action: 'fork',
        sourceSessionId: source.sessionId,
        targetSessionId: newSessionId,
        sourcePoint: request.sourcePoint ?? null,
        checkpointSeq: resolvedCheckpointSeq ?? null,
        status: 'completed',
        summary: request.summary ?? null,
        artifactIds: request.artifactIds ?? []
      })

      this.emitSessionUpdated(await this.buildSessionSummary(created), 'created')

      return {
        action: 'fork',
        sourceSessionId: source.sessionId,
        targetSessionId: newSessionId,
        transferId: transferRecord.id,
        transferredMessageCount,
        resolvedCheckpointSeq: resolvedCheckpointSeq ?? null,
        forkMode: 'portable_watermark'
      }
    }

    if (request.action === 'merge_back') {
      const targetSessionId = request.targetSessionId?.trim() || source.parentSessionId
      if (!targetSessionId) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'merge_back requires targetSessionId or a source session with parentSessionId'
        )
      }

      const target = await this.store.getSessionRecord(targetSessionId)
      if (!target) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.SessionNotFound,
          `Target session '${targetSessionId}' not found`
        )
      }

      this.assertSessionAccessible(target, caller, `target session '${targetSessionId}'`)

      const artifactIds = Array.isArray(request.artifactIds)
        ? request.artifactIds.filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0
          )
        : []

      // 1. Derive a real summary from explicit input -> latest child task summary -> latest assistant output.
      let rawSummary = request.summary?.trim() || ''
      const sourceTasks = await this.store.listTasks({ childSessionId: source.sessionId, limit: 1 })
      const latestTask = sourceTasks[0] ?? null
      if (!rawSummary && latestTask?.summary?.trim()) {
        rawSummary = latestTask.summary.trim()
      }
      if (!rawSummary) {
        const recentMessages = await this.store.listConversationMessages(source.sessionId, 20)
        for (let idx = recentMessages.length - 1; idx >= 0; idx -= 1) {
          const msg = recentMessages[idx]
          if (msg?.role === 'assistant' && msg.content.trim()) {
            rawSummary = msg.content.trim().slice(0, 1200)
            break
          }
        }
      }
      if (!rawSummary) {
        rawSummary = `Summary from "${source.title || source.sessionId}"`
      }
      const summaryText = redactOrchestrationText(rawSummary, this.getSecrets()).text

      // 2. Inspect real Git worktree diff when the source session owns an isolated worktree.
      let worktreeDiffSummary: OrchestrationWorktreeDiffSummary | null = null
      if (source.worktreeId && this.adapter.getWorktreeDiff) {
        try {
          const diff = await this.adapter.getWorktreeDiff(source.worktreeId)
          worktreeDiffSummary = {
            worktreeId: diff.worktreeId,
            branch: diff.branch,
            dirty: diff.dirty,
            changedFileCount: diff.changedFiles.length,
            changedFiles: diff.changedFiles.slice(0, 50)
          }
          if (diff.patch.trim() && this.storeArtifactFn) {
            const redactedPatch = redactOrchestrationText(diff.patch, this.getSecrets()).text
            const stored = await this.storeArtifactFn({
              sessionId: source.sessionId,
              taskId: latestTask?.id ?? null,
              kind: 'diff',
              title: `Worktree diff (${diff.branch})`,
              content: redactedPatch
            })
            if (stored?.artifact?.id && !artifactIds.includes(stored.artifact.id)) {
              artifactIds.push(stored.artifact.id)
            }
          }
        } catch {
          // Worktree may already have been released or removed; keep summary transfer honest.
        }
      }

      const lines: string[] = [`[Summary from ${source.title || source.sessionId}]`, summaryText]
      if (worktreeDiffSummary) {
        const fileList = worktreeDiffSummary.changedFiles
          .slice(0, 10)
          .map((file) => `${file.status} ${file.path}`)
          .join(', ')
        lines.push(
          worktreeDiffSummary.changedFileCount > 0
            ? `Worktree (${worktreeDiffSummary.branch}): ${worktreeDiffSummary.changedFileCount} changed file(s)${fileList ? ` — ${fileList}` : ''}`
            : `Worktree (${worktreeDiffSummary.branch}): clean working tree (no file changes)`
        )
      }
      if (artifactIds.length > 0) {
        lines.push(`Attachments: ${artifactIds.join(', ')}`)
      }
      const mergeMessage = lines.join('\n')

      await this.store.appendConversationMessage(target.sessionId, {
        role: 'assistant',
        content: mergeMessage,
        status: 'complete',
        meta: {
          orchestrationTransfer: 'merge_back',
          sourceSessionId: source.sessionId,
          artifactIds,
          ...(worktreeDiffSummary ? { worktreeDiff: worktreeDiffSummary } : {})
        }
      })

      const transferRecord = await this.store.recordContextTransfer({
        action: 'merge_back',
        sourceSessionId: source.sessionId,
        targetSessionId: target.sessionId,
        sourcePoint: request.sourcePoint ?? null,
        checkpointSeq: null,
        status: 'completed',
        summary: summaryText,
        artifactIds
      })

      const refreshedTarget = (await this.store.getSessionRecord(target.sessionId)) ?? target
      this.emitSessionUpdated(await this.buildSessionSummary(refreshedTarget), 'updated')

      return {
        action: 'merge_back',
        sourceSessionId: source.sessionId,
        targetSessionId: target.sessionId,
        transferId: transferRecord.id,
        transferredMessageCount: 1,
        summary: summaryText,
        artifactIds,
        worktreeDiff: worktreeDiffSummary
      }
    }

    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Unsupported transfer action '${String(request.action)}'`
    )
  }

  async getWorktreeDiff(
    caller: OrchestrationCallerContext,
    request: OrchestrationGetWorktreeDiffRequest
  ): Promise<OrchestrationGetWorktreeDiffResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required to inspect a worktree diff'
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }

    this.assertSessionAccessible(session, caller, `session '${sessionId}'`)

    if (!session.worktreeId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        `Session '${sessionId}' does not have an attached isolated worktree`
      )
    }
    if (!this.adapter.getWorktreeDiff) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree diff inspection is not configured on the execution adapter'
      )
    }

    const maxBytes =
      typeof request.maxBytes === 'number' && Number.isFinite(request.maxBytes)
        ? Math.min(256 * 1024, Math.max(1024, Math.floor(request.maxBytes)))
        : 128 * 1024
    const diff = await this.adapter.getWorktreeDiff(session.worktreeId, { maxBytes })
    const redactedPatch = redactOrchestrationText(diff.patch, this.getSecrets()).text
    return {
      sessionId,
      worktreeId: diff.worktreeId,
      branch: diff.branch,
      dirty: diff.dirty,
      changedFiles: diff.changedFiles,
      patch: redactedPatch,
      truncated: diff.truncated,
      byteLength: Buffer.byteLength(redactedPatch, 'utf8')
    }
  }

  private async runAndVerifyWorktreeSetupScripts(params: {
    sessionId: string
    worktreeId: string
    worktreePath: string
    projectConfig: OrchestrationProjectConfigRecord | null
  }): Promise<string | null> {
    const setupScripts = (params.projectConfig?.scripts ?? []).filter(
      (script) => script.runOnWorktreeCreate === true && script.command.trim().length > 0
    )
    if (setupScripts.length === 0 || !this.adapter.runWorktreeSetupScripts) {
      return null
    }

    const setupResult = await this.adapter.runWorktreeSetupScripts(
      params.worktreePath,
      setupScripts
    )
    const redactedLog = redactOrchestrationText(setupResult.log, this.getSecrets()).text
    let artifactId: string | null = null
    if (this.storeArtifactFn && redactedLog.trim().length > 0) {
      const stored = await this.storeArtifactFn({
        sessionId: params.sessionId,
        kind: 'log',
        title: setupResult.ok
          ? `Worktree setup log (${params.worktreeId})`
          : `Worktree setup failed (${setupResult.failedScriptId ?? 'unknown'})`,
        content: redactedLog
      })
      artifactId = stored?.artifact?.id ?? null
    }

    if (!setupResult.ok) {
      // Roll back the clean newly created worktree on setup failure to prevent zombie directories.
      this.worktreeMetaCache.delete(params.worktreeId)
      await this.adapter.releaseWorktreeIfClean?.(params.worktreeId).catch(() => undefined)
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        `WORKTREE_SETUP_FAILED: Setup script '${setupResult.failedScriptId ?? 'unknown'}' exited with code ${setupResult.exitCode ?? 'timeout'}`,
        {
          failedScriptId: setupResult.failedScriptId,
          exitCode: setupResult.exitCode,
          setupArtifactId: artifactId
        }
      )
    }

    return artifactId
  }

  /**
   * L007: Introspects whether a session is attached to an isolated Git worktree, its branch,
   * dirty/ahead/behind state, and environment default `startFromOrigin`.
   */
  async worktreeStatus(
    caller: OrchestrationCallerContext,
    request?: OrchestrationWorktreeStatusRequest
  ): Promise<OrchestrationWorktreeStatusResult> {
    const sessionId = request?.sessionId?.trim() || caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for worktreeStatus'
      )
    }
    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}'`)

    const defaultStartFromOrigin =
      (await this.adapter.getDefaultStartFromOrigin?.(session.environmentId)) ?? false
    const multiRepoRecords = await this.store.listSessionWorktrees(sessionId)

    if (!session.worktreeId) {
      const projectConfig = session.projectId
        ? ((await this.adapter.getProjectConfig?.(session.projectId)) ?? null)
        : null
      return {
        sessionId,
        attached: false,
        worktreeId: null,
        worktreePath: null,
        branch: null,
        projectRoot: projectConfig?.rootPath ?? this.sessionCwdCache.get(sessionId) ?? null,
        dirty: false,
        ahead: 0,
        behind: 0,
        defaultStartFromOrigin,
        multiRepoCount: multiRepoRecords.length
      }
    }

    const inspected = await this.adapter.inspectWorktreeStatus?.(session.worktreeId)
    const fallbackMeta = await this.resolveWorktreeMeta(session.worktreeId)
    const secrets = this.getSecrets()
    return {
      sessionId,
      attached: true,
      worktreeId: session.worktreeId,
      worktreePath: inspected?.worktreePath ?? fallbackMeta?.path ?? null,
      branch:
        inspected?.branch || fallbackMeta?.branch
          ? redactOrchestrationText(inspected?.branch ?? fallbackMeta?.branch ?? '', secrets).text
          : null,
      projectRoot: inspected?.projectRoot ?? null,
      dirty: inspected?.dirty ?? false,
      ahead: inspected?.ahead ?? 0,
      behind: inspected?.behind ?? 0,
      defaultStartFromOrigin,
      multiRepoCount: multiRepoRecords.length
    }
  }

  /**
   * L007: Lists repository Git worktrees (excluding detached) and local/remote branches with
   * pagination, query/refKind filtering, and active session ownership projection.
   */
  async worktreeList(
    caller: OrchestrationCallerContext,
    request: OrchestrationWorktreeListRequest = {}
  ): Promise<OrchestrationWorktreeListResult> {
    if (!this.adapter.listWorktreesAndBranches) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree listing is not configured on the execution adapter'
      )
    }

    let repoRoot: string | null = null
    if (request.projectId?.trim()) {
      const proj = await this.adapter.getProjectConfig?.(request.projectId.trim())
      if (proj?.rootPath) repoRoot = proj.rootPath
    }
    if (!repoRoot) {
      const targetSessionId = request.sessionId?.trim() || caller.sessionId?.trim()
      if (targetSessionId) {
        const session = await this.store.getSessionRecord(targetSessionId)
        if (!session) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.SessionNotFound,
            `Session '${targetSessionId}' not found`
          )
        }
        this.assertSessionAccessible(session, caller, `session '${targetSessionId}'`)
        if (session.worktreeId) {
          const status = await this.adapter.inspectWorktreeStatus?.(session.worktreeId)
          if (status?.projectRoot) repoRoot = status.projectRoot
        }
        if (!repoRoot && session.projectId) {
          const proj = await this.adapter.getProjectConfig?.(session.projectId)
          if (proj?.rootPath) repoRoot = proj.rootPath
        }
        if (!repoRoot) {
          repoRoot = this.sessionCwdCache.get(targetSessionId) ?? null
        }
      }
    }

    if (!repoRoot) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Unable to resolve a repository root for worktreeList; pass projectId or a sessionId with a workspace'
      )
    }

    const activeSessions = await this.store.listSessionRecords({
      includeSubagents: true,
      unbounded: true
    })
    const ownerByWorktreeId = new Map<string, string>()
    for (const s of activeSessions) {
      if (s.worktreeId && this.canAccessSession(s, caller)) {
        ownerByWorktreeId.set(s.worktreeId, s.sessionId)
      }
    }

    return await this.adapter.listWorktreesAndBranches(repoRoot, {
      ...(request.query ? { query: request.query } : {}),
      ...(request.refKind ? { refKind: request.refKind } : {}),
      ...(request.includeMatchingRemoteRefs !== undefined
        ? { includeMatchingRemoteRefs: request.includeMatchingRemoteRefs }
        : {}),
      ...(request.cursor ? { cursor: request.cursor } : {}),
      ...(request.limit !== undefined ? { limit: request.limit } : {}),
      ownerByWorktreeId
    })
  }

  /**
   * L009: Preflights (`dryRun: true`) or merges a child session's isolated worktree back into
   * the target branch with structured conflict artifact capture, optional conflict-resolution
   * task spawning, and audit transfer logging.
   */
  async mergeWorktree(
    caller: OrchestrationCallerContext,
    request: OrchestrationWorktreeMergeRequest
  ): Promise<OrchestrationWorktreeMergeResult> {
    if (comparePermissionLevel(caller.permissionCeiling, 'workspace-write') < 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `mergeWorktree requires at least 'workspace-write' permission (caller ceiling: '${caller.permissionCeiling}')`
      )
    }
    const sourceSessionId = request.sourceSessionId?.trim()
    if (!sourceSessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sourceSessionId is required for mergeWorktree'
      )
    }
    const source = await this.store.getSessionRecord(sourceSessionId)
    if (!source) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Source session '${sourceSessionId}' not found`
      )
    }
    this.assertSessionAccessible(source, caller, `source session '${sourceSessionId}'`)

    if (!source.worktreeId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        `Session '${sourceSessionId}' does not have an attached worktree to merge`
      )
    }
    if (!this.adapter.mergeWorktreeBack) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree merge-back is not configured on the execution adapter'
      )
    }

    let outcome: MergeWorktreeBackResult
    try {
      outcome = await this.adapter.mergeWorktreeBack({
        worktreeId: source.worktreeId,
        ...(request.targetBranch?.trim() ? { targetBranch: request.targetBranch.trim() } : {}),
        strategy: request.strategy,
        dryRun: request.dryRun === true,
        cleanupWorktree: request.cleanupWorktree === true
      })
    } catch (error) {
      if (isGitWorktreeError(error)) {
        if (error.code === 'WORKTREE_TARGET_DIRTY') {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeTargetDirty,
            error.message,
            { changedFiles: error.changedFiles }
          )
        }
        if (error.code === 'WORKTREE_MERGE_CONFLICT') {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.WorktreeMergeConflict,
            error.message
          )
        }
      }
      throw error
    }

    let conflictArtifactId: string | null = null
    if (outcome.hasConflicts && outcome.conflictReport && this.storeArtifactFn) {
      const redactedReport = redactOrchestrationText(outcome.conflictReport, this.getSecrets()).text
      const stored = await this.storeArtifactFn({
        sessionId: source.sessionId,
        kind: 'diff',
        title: `Merge conflict report (${outcome.sourceBranch} -> ${outcome.targetBranch})`,
        content: redactedReport
      })
      conflictArtifactId = stored?.artifact?.id ?? null
    }

    let conflictTaskId: string | null = null
    if (outcome.hasConflicts && request.spawnConflictTask === true && !request.dryRun) {
      const conflictPrompt = [
        `Resolve merge conflicts merging branch '${outcome.sourceBranch}' into '${outcome.targetBranch}'.`,
        `Conflicting files: ${outcome.conflicts.map((c) => `${c.path} (${c.reason})`).join(', ')}.`,
        ...(conflictArtifactId ? [`Conflict diagnostic artifact: ${conflictArtifactId}`] : [])
      ].join('\n')
      const spawned = await this.spawnSession(caller, {
        title: `Resolve conflicts: ${outcome.sourceBranch} -> ${outcome.targetBranch}`,
        executorProfileId: source.executorProfileId,
        model: source.model ?? undefined,
        cwd: outcome.repoRoot,
        projectId: source.projectId,
        role: 'worker',
        parentSessionId: source.parentSessionId ?? caller.sessionId ?? source.sessionId,
        rootRunGroupId: source.rootRunGroupId,
        permissionMode: clampPermissionCeiling('workspace-write', caller.permissionCeiling),
        environmentId: source.environmentId,
        initialPrompt: conflictPrompt
      })
      conflictTaskId = spawned.sessionId
    }

    if (outcome.merged) {
      if (outcome.cleanedUpWorktree) {
        this.worktreeMetaCache.delete(source.worktreeId)
        const updated = await this.store.updateSessionMetadata(source.sessionId, {
          worktreeId: null
        })
        if (updated) {
          this.emitSessionUpdated(await this.buildSessionSummary(updated), 'updated')
        }
      }
      await this.store.recordContextTransfer({
        action: 'merge_back',
        sourceSessionId: source.sessionId,
        targetSessionId: source.parentSessionId ?? source.sessionId,
        status: 'completed',
        summary: `Merged ${outcome.sourceBranch} into ${outcome.targetBranch} (${outcome.strategy}) @ ${outcome.mergeCommit ?? 'HEAD'}`,
        artifactIds: conflictArtifactId ? [conflictArtifactId] : []
      })
    }

    return {
      sourceSessionId: source.sessionId,
      targetBranch: outcome.targetBranch,
      strategy: outcome.strategy,
      dryRun: outcome.dryRun,
      ok: outcome.ok,
      merged: outcome.merged,
      hasConflicts: outcome.hasConflicts,
      conflicts: outcome.conflicts,
      conflictArtifactId,
      conflictTaskId,
      preMergeHead: outcome.preMergeHead,
      mergeCommit: outcome.mergeCommit,
      cleanedUpWorktree: outcome.cleanedUpWorktree
    }
  }

  /**
   * L009: Atomically reverts a repository to `preMergeHead` after a worktree merge.
   */
  async revertWorktreeMerge(
    caller: OrchestrationCallerContext,
    request: OrchestrationWorktreeRevertRequest
  ): Promise<OrchestrationWorktreeRevertResult> {
    if (comparePermissionLevel(caller.permissionCeiling, 'workspace-write') < 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `revertWorktreeMerge requires at least 'workspace-write' permission`
      )
    }
    if (!this.adapter.revertWorktreeMerge) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree merge revert is not configured on the execution adapter'
      )
    }
    return await this.adapter.revertWorktreeMerge(request.projectRoot, request.preMergeHead)
  }

  /**
   * L010: Returns aggregated diffs across all worktrees bound to a multi-repo session.
   */
  async getMultiRepoWorktreeDiff(
    caller: OrchestrationCallerContext,
    sessionId: string,
    options?: { maxBytesPerRepo?: number }
  ): Promise<OrchestrationMultiRepoWorktreeDiffResult> {
    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(session, caller, `session '${sessionId}'`)
    return await this.multiRepoCoordinator.getAggregatedDiff(sessionId, options)
  }

  /**
   * L010: Releases all clean worktrees bound to a session while independently preserving dirty ones.
   */
  async releaseSessionWorktrees(
    sessionId: string,
    options?: { force?: boolean }
  ): Promise<{ released: string[]; preservedDirty: string[]; failed: string[] }> {
    const multi = await this.multiRepoCoordinator.releaseSessionWorktrees(sessionId, options)
    for (const id of multi.released) {
      this.worktreeMetaCache.delete(id)
    }
    return multi
  }

  async worktreeHandoff(
    caller: OrchestrationCallerContext,
    request: OrchestrationWorktreeHandoffRequest & { sessionId?: string; repoRoot?: string }
  ): Promise<OrchestrationWorktreeHandoffResult> {
    const sessionId =
      caller.kind === 'session'
        ? caller.sessionId?.trim()
        : (request.sessionId ?? caller.sessionId)?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'sessionId is required for worktree handoff'
      )
    }

    const slug = request.slug?.trim()
    if (!slug) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Worktree handoff requires a non-empty slug'
      )
    }

    const session = await this.store.getSessionRecord(sessionId)
    if (!session) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }

    this.assertSessionAccessible(session, caller, `session '${sessionId}'`)

    // L007 fail-closed guard: prevent duplicate worktree handoff on an already-isolated session.
    if (session.worktreeId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeAlreadyAttached,
        `Session '${sessionId}' is already attached to worktree '${session.worktreeId}'. Release it or spawn a child session instead of nesting worktree handoffs.`
      )
    }

    if (!this.adapter.acquireWorktree) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'Worktree acquisition is not configured on the execution adapter'
      )
    }

    const projectConfig = session.projectId
      ? ((await this.adapter.getProjectConfig?.(session.projectId)) ?? null)
      : null
    const repoRoot =
      request.repoRoot?.trim() || projectConfig?.rootPath || this.sessionCwdCache.get(sessionId)
    if (!repoRoot) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        'repoRoot is required to acquire a handoff worktree'
      )
    }

    const effectiveStartFromOrigin =
      request.startFromOrigin ??
      (await this.adapter.getDefaultStartFromOrigin?.(session.environmentId)) ??
      false

    const acquired = await this.adapter.acquireWorktree({
      sessionId,
      repoRoot,
      baseRef: request.baseRef?.trim() || undefined,
      slug,
      ...(effectiveStartFromOrigin ? { startFromOrigin: true } : {})
    })
    this.worktreeMetaCache.set(acquired.worktreeId, {
      branch: acquired.branch,
      path: acquired.worktreePath
    })

    let setupArtifactId: string | null = null
    if (request.runSetupScript !== false) {
      setupArtifactId = await this.runAndVerifyWorktreeSetupScripts({
        sessionId,
        worktreeId: acquired.worktreeId,
        worktreePath: acquired.worktreePath,
        projectConfig
      })
    }

    this.sessionCwdCache.set(sessionId, acquired.worktreePath)

    const updated = await this.store.updateSessionMetadata(sessionId, {
      worktreeId: acquired.worktreeId
    })

    if (request.continuationPrompt?.trim()) {
      const resolved = await this.resolveExplicitExecutor(
        session.executorProfileId,
        session.environmentId
      )
      const runGroupId = session.rootRunGroupId ?? caller.runGroupId ?? `rg_${sessionId}`
      const invokeOptions = markSchedulerProfileAuthority(
        {
          metadata: {
            profileId: resolved.profileId,
            sessionId,
            runGroupId,
            worktreeId: acquired.worktreeId
          }
        },
        resolved.profileId
      )
      await this.adapter.dispatchSession({
        sessionId,
        runGroupId,
        executorProfileId: resolved.profileId,
        invokeOptions,
        model: session.model,
        prompt: request.continuationPrompt.trim(),
        mode: 'auto',
        permissionCeiling: session.permissionCeiling,
        cwd: acquired.worktreePath,
        worktreeId: acquired.worktreeId,
        worktreePath: acquired.worktreePath,
        hopDepth: caller.hopDepth,
        dispatchKind: 'send'
      })
    }

    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'updated')
    }

    return {
      sessionId,
      worktreeId: acquired.worktreeId,
      worktreePath: acquired.worktreePath,
      branch: acquired.branch,
      ...(acquired.startedFromOrigin !== undefined
        ? { startedFromOrigin: acquired.startedFromOrigin }
        : {}),
      ...(setupArtifactId !== null ? { setupArtifactId } : {})
    }
  }

  async scheduleCreate(
    caller: OrchestrationCallerContext,
    request: OrchestrationScheduleCreateRequest
  ): Promise<OrchestrationScheduleCreateResult> {
    const targetSessionId = request.targetSessionId?.trim()
    const memo = typeof request.memo === 'string' ? request.memo.trim() : ''
    if (!targetSessionId || !memo) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'targetSessionId and non-empty memo are required for scheduleCreate'
      )
    }

    const hasRunAt = typeof request.runAt === 'number' && Number.isFinite(request.runAt)
    const cron =
      typeof request.cron === 'string' && request.cron.trim() ? request.cron.trim() : null
    if (!hasRunAt && !cron) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'scheduleCreate requires either runAt (epoch ms) or a 5-field cron expression'
      )
    }

    const target = await this.store.getSessionRecord(targetSessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Target session '${targetSessionId}' not found`
      )
    }

    this.assertSessionAccessible(target, caller, `target session '${targetSessionId}'`)

    const now = this.clock.now()
    if (!hasRunAt) {
      validateAndComputeNextCronRun(cron!, now)
    }
    const redactedMemo = redactOrchestrationText(memo, this.getSecrets()).text

    if (this.adapter.createSchedule) {
      return await this.adapter.createSchedule({
        targetSessionId,
        memo: redactedMemo,
        ...(hasRunAt ? { runAt: Math.floor(request.runAt!) } : {}),
        ...(cron ? { cron } : {})
      })
    }

    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.Disabled,
      'ORCHESTRATION_SCHEDULE_UNAVAILABLE: Scheduled orchestration wakeups require a persistent scheduler adapter'
    )
  }

  async listBoard(request?: OrchestrationListBoardRequest): Promise<OrchestrationListBoardResult> {
    const items = await this.store.listBoardItems(request)
    return { items }
  }

  async updateBoard(
    caller: OrchestrationCallerContext,
    request: OrchestrationUpdateBoardRequest,
    options?: { throwOnConflict?: boolean }
  ): Promise<OrchestrationUpdateBoardResult> {
    const previous = await this.store.getBoardItem(request.scopeId.trim(), request.key.trim())
    const ownerSessionId =
      caller.kind === 'session'
        ? (caller.sessionId ?? null)
        : (request.ownerSessionId ?? caller.sessionId ?? null)

    const result = await this.store.upsertBoardItem(
      {
        ...request,
        ownerSessionId
      },
      options
    )

    if (result.ok && result.item) {
      let reason: OrchestrationBoardUpdatedPayload['reason'] = previous ? 'updated' : 'created'
      if (
        result.item.claimRepoBranch &&
        result.item.status !== 'completed' &&
        result.item.status !== 'cancelled'
      ) {
        if (
          !previous?.claimRepoBranch ||
          previous.claimRepoBranch !== result.item.claimRepoBranch
        ) {
          reason = 'claimed'
        }
      } else if (
        previous?.claimRepoBranch &&
        (!result.item.claimRepoBranch ||
          result.item.status === 'completed' ||
          result.item.status === 'cancelled')
      ) {
        reason = 'released'
      }
      this.emitBoardUpdated(result.item, reason)
      await this.triggerPeerBoardWakeups(caller, result.item).catch(() => undefined)
    }

    return result
  }

  /**
   * L020: Peer-to-peer reactive board wakeup when a card names unblocked session IDs or
   * `@sess_...` mentions in its summary, strictly guarded by `pingPongGuard` and `auto_turns` budget.
   */
  private async triggerPeerBoardWakeups(
    caller: OrchestrationCallerContext,
    item: OrchestrationBoardItem
  ): Promise<void> {
    const candidateIds = new Set<string>()
    for (const rawId of item.unblocks) {
      const trimmed = rawId.trim()
      if (trimmed) candidateIds.add(trimmed)
    }
    const mentionRegex = /@(sess_[a-zA-Z0-9_-]+)/g
    let match: RegExpExecArray | null = mentionRegex.exec(item.summary)
    while (match) {
      if (match[1]) candidateIds.add(match[1])
      match = mentionRegex.exec(item.summary)
    }
    if (candidateIds.size === 0) return

    const senderSessionId = item.ownerSessionId ?? caller.sessionId ?? null
    const senderRecord = senderSessionId ? await this.store.getSessionRecord(senderSessionId) : null
    const senderEnv = senderRecord?.environmentId ?? caller.environmentId ?? 'local'
    const hasProgress = item.status === 'completed' || item.artifactIds.length > 0

    for (const peerSessionId of candidateIds) {
      if (senderSessionId && peerSessionId === senderSessionId) continue
      const peer = await this.store.getSessionRecord(peerSessionId)
      if (!peer) continue
      if (peer.environmentId !== senderEnv) continue

      const runGroupId =
        peer.rootRunGroupId ?? senderRecord?.rootRunGroupId ?? caller.runGroupId ?? item.scopeId
      if (
        senderRecord?.rootRunGroupId &&
        peer.rootRunGroupId &&
        senderRecord.rootRunGroupId !== peer.rootRunGroupId &&
        peer.sessionId !== senderRecord.parentSessionId &&
        peer.parentSessionId !== senderRecord.sessionId
      ) {
        continue
      }

      if (senderSessionId) {
        const pingCheck = this.budgetGuard.checkAndRecordSessionExchange({
          runGroupId,
          fromSessionId: senderSessionId,
          toSessionId: peer.sessionId,
          hasProgress
        })
        if (!pingCheck.allowed) {
          await this.humanInbox.createBudgetEscalation({
            sessionId: senderSessionId,
            payload: {
              runGroupId,
              reason: 'ping_pong',
              currentCount: pingCheck.currentCount,
              limit: pingCheck.limit,
              summary: pingCheck.message ?? 'Peer board wakeup ping-pong loop detected'
            }
          })
          continue
        }
      }

      const turnCheck = this.budgetGuard.consumeAutoTurn(runGroupId, {
        sessionId: peer.sessionId,
        summary: `Peer board wakeup for '${peer.sessionId}' on card '${item.key}'`
      })
      if (!turnCheck.allowed) {
        await this.humanInbox.createBudgetEscalation({
          sessionId: peer.sessionId,
          payload: {
            runGroupId,
            reason: turnCheck.reason ?? 'auto_turns',
            currentCount: turnCheck.currentCount,
            limit: turnCheck.limit,
            summary: turnCheck.message ?? 'Automated turn budget exceeded on peer board wakeup'
          }
        })
        continue
      }

      const redactedSummary = redactOrchestrationText(item.summary, this.getSecrets()).text
      const wakeupPrompt = [
        '[Orchestration Peer Board Update]',
        JSON.stringify(
          {
            scopeId: item.scopeId,
            key: item.key,
            status: item.status,
            ownerSessionId: item.ownerSessionId,
            summary: redactedSummary,
            artifactIds: item.artifactIds
          },
          null,
          2
        )
      ].join('\n')

      await this.dispatchControlPlaneContinuation({
        targetSessionId: peer.sessionId,
        runGroupId,
        prompt: wakeupPrompt,
        dispatchKind: 'continuation_wakeup'
      })
    }
  }

  // ===========================================================================
  // Batch 2 Control-Plane Operations (L001–L006)
  // ===========================================================================

  private async allocateScratchDirectory(sessionId: string): Promise<string> {
    const safeSegment = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_')
    if (!safeSegment || safeSegment === '.' || safeSegment === '..') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Invalid scratch session identifier'
      )
    }
    await mkdir(this.scratchBaseDir, { recursive: true, mode: 0o700 })
    const canonicalBase = await realpath(this.scratchBaseDir)
    const targetDir = path.join(canonicalBase, safeSegment)
    const rel = path.relative(canonicalBase, targetDir)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Scratch workspace path escapes managed scratch root'
      )
    }
    await mkdir(targetDir, { recursive: true, mode: 0o700 })
    const canonicalTarget = await realpath(targetDir)
    const canonicalRel = path.relative(canonicalBase, canonicalTarget)
    if (!canonicalRel || canonicalRel.startsWith('..') || path.isAbsolute(canonicalRel)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Scratch workspace symlink escape rejected'
      )
    }
    return canonicalTarget
  }

  private async validateAndPrepareAttachments(
    targetSessionId: string,
    executorProfileId: string,
    attachments: readonly OrchestrationAttachmentRef[]
  ): Promise<{
    attachments: OrchestrationAttachmentRef[]
    textSuffix: string
    degradedToTextRefs: boolean
  }> {
    if (!Array.isArray(attachments) || attachments.length < 1 || attachments.length > 8) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.AttachmentInvalid,
        'attachments must contain between 1 and 8 registered references'
      )
    }

    const verified: Array<
      OrchestrationAttachmentRef & { resolvedSize: number; resolvedMime: string }
    > = []
    for (const raw of attachments) {
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id || id.includes('/') || id.includes('\\') || id.includes('..')) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.AttachmentInvalid,
          `Attachment id '${String(raw.id)}' is invalid; raw file paths are forbidden`
        )
      }
      if (raw.source === 'conversation_attachment') {
        const record = await this.store.getConversationAttachment(id)
        if (!record) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.AttachmentInvalid,
            `Conversation attachment '${id}' does not exist`
          )
        }
        const mime = record.mimeType
        if (!ALLOWED_ATTACHMENT_MIMES.has(mime)) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.AttachmentInvalid,
            `Attachment MIME type '${mime}' is not allowed`
          )
        }
        const cap = ALLOWED_IMAGE_MIMES.has(mime)
          ? MAX_ATTACHMENT_IMAGE_BYTES
          : MAX_ATTACHMENT_FILE_BYTES
        if (record.size > cap) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.AttachmentInvalid,
            `Attachment '${id}' exceeds ${cap} byte size limit`
          )
        }
        verified.push({
          id: record.id,
          source: 'conversation_attachment',
          name: raw.name ?? record.name ?? undefined,
          mimeType: mime,
          ...(raw.pastedText ? { pastedText: true } : {}),
          resolvedSize: record.size,
          resolvedMime: mime
        })
      } else if (raw.source === 'orchestration_artifact') {
        const artifact = await this.store.getArtifact(id)
        if (!artifact) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.AttachmentInvalid,
            `Orchestration artifact '${id}' does not exist`
          )
        }
        const inferredMime =
          raw.mimeType && ALLOWED_ATTACHMENT_MIMES.has(raw.mimeType)
            ? raw.mimeType
            : artifact.kind === 'json'
              ? 'application/json'
              : artifact.kind === 'markdown'
                ? 'text/markdown'
                : 'text/plain'
        if (raw.mimeType && !ALLOWED_ATTACHMENT_MIMES.has(raw.mimeType)) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.AttachmentInvalid,
            `Attachment MIME type '${raw.mimeType}' is not allowed`
          )
        }
        if (artifact.byteSize > MAX_ATTACHMENT_FILE_BYTES) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.AttachmentInvalid,
            `Artifact '${id}' exceeds ${MAX_ATTACHMENT_FILE_BYTES} byte size limit`
          )
        }
        verified.push({
          id: artifact.id,
          source: 'orchestration_artifact',
          name: raw.name ?? artifact.title,
          mimeType: inferredMime,
          ...(raw.pastedText ? { pastedText: true } : {}),
          resolvedSize: artifact.byteSize,
          resolvedMime: inferredMime
        })
      } else {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.AttachmentInvalid,
          `Unsupported attachment source '${String(raw.source)}'`
        )
      }
    }

    const cleanRefs: OrchestrationAttachmentRef[] = verified.map(
      ({ resolvedSize: _s, resolvedMime: _m, ...ref }) => ref
    )
    const clonedRefs = this.adapter.cloneAttachmentsToSession
      ? await this.adapter.cloneAttachmentsToSession(targetSessionId, cleanRefs)
      : cleanRefs

    const supportsImages = this.adapter.supportsImageAttachments
      ? this.adapter.supportsImageAttachments(executorProfileId)
      : executorProfileId === DEFAULT_PI_EXECUTOR_PROFILE_ID
    const hasImages = verified.some((item) => ALLOWED_IMAGE_MIMES.has(item.resolvedMime))
    const degradedToTextRefs = hasImages && !supportsImages

    const refLines = clonedRefs.map((ref) => {
      const label = ref.name ? `${ref.name} ` : ''
      const pasteTag = ref.pastedText ? ', pasted-text' : ''
      return `- [Attachment ${ref.source}:${ref.id}] ${label}(${ref.mimeType ?? 'application/octet-stream'}${pasteTag})`
    })
    const textSuffix =
      degradedToTextRefs || clonedRefs.some((ref) => ref.source === 'orchestration_artifact')
        ? `Attached references:\n${refLines.join('\n')}`
        : ''

    return {
      attachments: clonedRefs,
      textSuffix,
      degradedToTextRefs
    }
  }

  /**
   * L001: Inspect, edit, cancel, reorder (`beforeRunId`), or atomically promote queued inputs
   * into a live steering message on the target session.
   */
  async queueSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationQueueRequest
  ): Promise<OrchestrationQueueResult> {
    const sessionId = request.sessionId?.trim() || caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for queue operations'
      )
    }

    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(target, caller, `session '${sessionId}' queue`)

    const listAll = async (): Promise<
      Array<{
        id: string
        text: string
        priority: number | null
        createdAt: number
        position: number
      }>
    > => {
      if (!this.adapter.listQueuedInputs) return []
      return await this.adapter.listQueuedInputs(sessionId)
    }

    if (request.action === 'list') {
      const all = await listAll()
      const offset = request.cursor && /^\d+$/.test(request.cursor) ? Number(request.cursor) : 0
      const limit =
        typeof request.limit === 'number' && Number.isInteger(request.limit)
          ? Math.max(1, Math.min(100, request.limit))
          : 50
      const page = all.slice(offset, offset + limit)
      const items: OrchestrationQueueItemView[] = page.map((item) => {
        const redacted = redactOrchestrationText(item.text, this.getSecrets()).text
        return {
          id: item.id,
          sessionId,
          position: item.position,
          priority: item.priority,
          textPreview: redacted.slice(0, 240),
          createdAt: item.createdAt
        }
      })
      return {
        sessionId,
        action: 'list',
        items,
        nextCursor: offset + page.length < all.length ? String(offset + page.length) : null
      }
    }

    const queuedRunId = request.queuedRunId?.trim()
    if (!queuedRunId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `queuedRunId is required for queue action '${request.action}'`
      )
    }

    if (request.action === 'read') {
      const all = await listAll()
      const found = all.find((item) => item.id === queuedRunId)
      if (!found) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.QueueItemAlreadyDispatched,
          `Queued item '${queuedRunId}' was not found or has already been dispatched`
        )
      }
      const redacted = redactOrchestrationText(found.text, this.getSecrets()).text
      const truncated = redacted.length > MAX_QUEUE_READ_CHARS
      const boundedText = truncated ? redacted.slice(0, MAX_QUEUE_READ_CHARS) : redacted
      return {
        sessionId,
        action: 'read',
        item: {
          id: found.id,
          sessionId,
          position: found.position,
          priority: found.priority,
          textPreview: boundedText.slice(0, 240),
          text: boundedText,
          truncated,
          createdAt: found.createdAt
        }
      }
    }

    if (request.action === 'edit') {
      const nextText = typeof request.text === 'string' ? request.text.trim() : ''
      if (!nextText) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Non-empty text is required for queue edit'
        )
      }
      if (!this.adapter.editQueuedInput) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Queue editing is not supported by the active execution adapter'
        )
      }
      const updated = await this.adapter.editQueuedInput(sessionId, queuedRunId, nextText)
      if (!updated) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.QueueItemAlreadyDispatched,
          `Queued item '${queuedRunId}' has already been dispatched`
        )
      }
      const refreshed = (await listAll()).find((item) => item.id === queuedRunId)
      const redacted = redactOrchestrationText(refreshed?.text ?? nextText, this.getSecrets()).text
      return {
        sessionId,
        action: 'edit',
        item: {
          id: queuedRunId,
          sessionId,
          position: refreshed?.position ?? 0,
          priority: refreshed?.priority ?? null,
          textPreview: redacted.slice(0, 240),
          text: redacted.slice(0, MAX_QUEUE_READ_CHARS),
          createdAt: refreshed?.createdAt ?? this.clock.now()
        }
      }
    }

    if (request.action === 'cancel') {
      if (!this.adapter.cancelQueuedInput) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Queue cancellation is not supported by the active execution adapter'
        )
      }
      const removed = await this.adapter.cancelQueuedInput(sessionId, queuedRunId)
      if (!removed) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.QueueItemAlreadyDispatched,
          `Queued item '${queuedRunId}' has already been dispatched`
        )
      }
      return {
        sessionId,
        action: 'cancel',
        cancelled: true
      }
    }

    if (request.action === 'reorder') {
      if (request.beforeRunId === undefined) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'beforeRunId (string or null) is required for queue reorder'
        )
      }
      if (!this.adapter.reorderQueuedInput) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Queue reordering is not supported by the active execution adapter'
        )
      }
      const current = await listAll()
      if (!current.some((item) => item.id === queuedRunId)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.QueueItemAlreadyDispatched,
          `Queued item '${queuedRunId}' has already been dispatched`
        )
      }
      const moved = await this.adapter.reorderQueuedInput(
        sessionId,
        queuedRunId,
        request.beforeRunId
      )
      if (!moved) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Unable to reorder '${queuedRunId}' before '${String(request.beforeRunId)}'`
        )
      }
      const updatedList = await listAll()
      return {
        sessionId,
        action: 'reorder',
        items: updatedList.map((item) => ({
          id: item.id,
          sessionId,
          position: item.position,
          priority: item.priority,
          textPreview: redactOrchestrationText(item.text, this.getSecrets()).text.slice(0, 240),
          createdAt: item.createdAt
        }))
      }
    }

    if (request.action === 'promote_to_steer') {
      const resolved = await this.resolveExplicitExecutor(
        target.executorProfileId,
        target.environmentId
      )
      if (resolved.descriptor?.supportsSteer !== true) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Executor '${resolved.profileId}' does not support live mid-turn steering`
        )
      }
      if (!this.adapter.promoteQueuedToSteer) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'promote_to_steer is not supported by the active execution adapter'
        )
      }
      try {
        const promoted = await this.adapter.promoteQueuedToSteer(
          sessionId,
          queuedRunId,
          request.targetRunId
        )
        return {
          sessionId,
          action: 'promote_to_steer',
          promotedToRunId: promoted.runId
        }
      } catch (error) {
        if (error instanceof SessionOrchestrationError) throw error
        const msg = error instanceof Error ? error.message : String(error)
        if (msg.includes('QUEUE_ITEM_ALREADY_DISPATCHED')) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.QueueItemAlreadyDispatched,
            `Queued item '${queuedRunId}' has already been dispatched`
          )
        }
        throw new SessionOrchestrationError(SessionOrchestrationErrorCode.InvalidInput, msg)
      }
    }

    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Unsupported queue action '${String(request.action)}'`
    )
  }

  /**
   * L002: Atomically pre-validate and batch-spawn 1–20 managed sessions with batch idempotency.
   */
  async createThreads(
    caller: OrchestrationCallerContext,
    request: OrchestrationCreateThreadsRequest
  ): Promise<OrchestrationCreateThreadsResult> {
    if (
      !Array.isArray(request.threads) ||
      request.threads.length < 1 ||
      request.threads.length > 20
    ) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'createThreads requires between 1 and 20 thread specifications'
      )
    }

    const callerKey = caller.sessionId ?? caller.kind
    const clientRequestId = request.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.batchCreateIdempotency.get(`${callerKey}\0${clientRequestId}`)
      if (cached) {
        return { ...cached, deduplicated: true }
      }
    }

    const callerEnv = this.resolveCallerEnvironmentId(caller)
    const callerRecord = caller.sessionId
      ? await this.store.getSessionRecord(caller.sessionId)
      : null
    const inheritedCwd = caller.sessionId ? this.sessionCwdCache.get(caller.sessionId) : undefined
    const runGroupId = caller.runGroupId ?? callerRecord?.rootRunGroupId ?? `rg_${randomUUID()}`

    if (caller.kind === 'session') {
      const nextHopDepth = caller.hopDepth + 1
      const hopCheck = this.budgetGuard.checkHopDepth(runGroupId, nextHopDepth, {
        sessionId: caller.sessionId
      })
      if (!hopCheck.allowed) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.HopDepthExceeded,
          hopCheck.message ?? 'Delegation hop depth exceeded'
        )
      }
      if (caller.sessionId) {
        const activeChildren = await this.store.countTasksByParentAndStatus(caller.sessionId, [
          'dispatched'
        ])
        const policy = this.budgetGuard.getPolicy(runGroupId)
        if (activeChildren + request.threads.length > policy.maxConcurrentChildren) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.ConcurrentChildrenExceeded,
            `Batch of ${request.threads.length} threads exceeds maxConcurrentChildren (${policy.maxConcurrentChildren}, active=${activeChildren})`
          )
        }
      }
    }

    for (let idx = 0; idx < request.threads.length; idx += 1) {
      const item = request.threads[idx]!
      if (!item.title || !item.title.trim()) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `threads[${idx}].title must be non-empty`
        )
      }
      const itemEnv = item.environmentId?.trim() || callerEnv || 'local'
      if (callerEnv && itemEnv !== callerEnv) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.UnauthorizedCaller,
          `threads[${idx}] cannot target environment '${itemEnv}' from '${callerEnv}'`
        )
      }
      await this.resolveExplicitExecutor(item.executorProfileId, itemEnv)
      if (item.permissionMode !== undefined) {
        if (!isSessionPermissionLevel(item.permissionMode)) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            `threads[${idx}] has invalid permissionMode '${String(item.permissionMode)}'`
          )
        }
        assertMonotonicPermissionCeiling(
          item.permissionMode,
          caller.permissionCeiling,
          `threads[${idx}]`
        )
      }
      const wt = resolveWorkspaceStrategy(item.worktree, item.workspaceStrategy)
      const wantsWt = wt.type === 'worktree' || wt.type === 'existing_worktree'
      if (item.scratch === true && (item.projectId || wantsWt)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.ScratchWorkspaceConflict,
          `threads[${idx}] cannot combine scratch: true with projectId or worktree`
        )
      }
    }

    const sessions: OrchestrationSpawnSessionResult[] = []
    for (const item of request.threads) {
      const spawned = await this.spawnSession(caller, {
        title: item.title,
        executorProfileId: item.executorProfileId,
        ...(item.model ? { model: item.model } : {}),
        ...(item.scratch
          ? { scratch: true }
          : {
              projectId:
                item.projectId !== undefined ? item.projectId : (callerRecord?.projectId ?? null),
              ...((item.cwd ?? inheritedCwd) ? { cwd: item.cwd ?? inheritedCwd } : {})
            }),
        ...(item.role ? { role: item.role } : {}),
        ...(item.worktree !== undefined ? { worktree: item.worktree } : {}),
        ...(item.workspaceStrategy ? { workspaceStrategy: item.workspaceStrategy } : {}),
        ...(item.interactionMode ? { interactionMode: item.interactionMode } : {}),
        ...(item.providerOptions ? { providerOptions: item.providerOptions } : {}),
        ...(item.providerInstanceId ? { providerInstanceId: item.providerInstanceId } : {}),
        ...(item.initialPrompt ? { initialPrompt: item.initialPrompt } : {}),
        ...(item.permissionMode ? { permissionMode: item.permissionMode } : {}),
        ...(item.environmentId ? { environmentId: item.environmentId } : {})
      })
      sessions.push(spawned)
    }

    const result: OrchestrationCreateThreadsResult = {
      sessions,
      deduplicated: false
    }
    if (clientRequestId) {
      rememberBounded(this.batchCreateIdempotency, `${callerKey}\0${clientRequestId}`, result)
    }
    return result
  }

  /**
   * L003: Idempotently interrupt an active run without destroying the session or evicting warm pools.
   */
  async interruptSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationInterruptSessionRequest
  ): Promise<OrchestrationInterruptSessionResult> {
    const callerKey = caller.sessionId ?? caller.kind
    const clientRequestId = request.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.interruptIdempotency.get(`${callerKey}\0${clientRequestId}`)
      if (cached) return cached
    }

    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for interruptSession'
      )
    }
    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(target, caller, `session '${sessionId}' interrupt`)

    const activeRunId = target.activeRunId
    const isWorking = target.state === 'working' && Boolean(activeRunId)
    const requestedRunId = request.runId?.trim()
    if (!isWorking || (requestedRunId && activeRunId !== requestedRunId)) {
      const noOp: OrchestrationInterruptSessionResult = {
        sessionId,
        interrupted: false,
        runId: activeRunId ?? null,
        state: target.state,
        warmPoolPreserved: true
      }
      if (clientRequestId) {
        rememberBounded(this.interruptIdempotency, `${callerKey}\0${clientRequestId}`, noOp)
      }
      return noOp
    }

    const interrupted = this.adapter.interruptSession
      ? await this.adapter.interruptSession(sessionId, activeRunId!, request.reason)
      : this.adapter.cancelRun
        ? await this.adapter.cancelRun(activeRunId!, request.reason ?? 'interrupted')
        : false

    if (interrupted) {
      const updated = await this.store.updateSessionMetadata(sessionId, {
        state: 'idle',
        activeRunId: null
      })
      if (updated) {
        this.emitSessionUpdated(await this.buildSessionSummary(updated), 'state_changed')
      }
    }

    const result: OrchestrationInterruptSessionResult = {
      sessionId,
      interrupted,
      runId: activeRunId ?? null,
      state: interrupted ? 'idle' : target.state,
      warmPoolPreserved: true
    }
    if (clientRequestId) {
      rememberBounded(this.interruptIdempotency, `${callerKey}\0${clientRequestId}`, result)
    }
    return result
  }

  /**
   * L003: Stop a specific external CLI sub-workflow without interrupting the parent session.
   */
  async stopWorkflow(
    caller: OrchestrationCallerContext,
    request: OrchestrationStopWorkflowRequest
  ): Promise<OrchestrationStopWorkflowResult> {
    const sessionId = request.sessionId?.trim()
    const subagentId = request.subagentId?.trim()
    if (!sessionId || !subagentId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId and subagentId are required for stopWorkflow'
      )
    }
    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(target, caller, `session '${sessionId}' workflow stop`)

    if (!this.adapter.stopWorkflow) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorkflowStopUnsupported,
        `Executor '${target.executorProfileId}' does not support targeted subagent workflow cancellation`
      )
    }
    const stopped = await this.adapter.stopWorkflow(sessionId, subagentId)
    if (!stopped) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorkflowStopUnsupported,
        `Executor '${target.executorProfileId}' could not stop subagent '${subagentId}' independently`
      )
    }
    return {
      sessionId,
      subagentId,
      stopped: true,
      parentSessionInterrupted: false
    }
  }

  /**
   * L004: 9-action session organization state machine (0-Hz lazy snooze expiry & deferred settle).
   */
  async organizeSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationOrganizeSessionRequest
  ): Promise<OrchestrationOrganizeSessionResult> {
    const sessionId = request.sessionId?.trim() || caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for organizeSession'
      )
    }
    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(target, caller, `session '${sessionId}' organize`)

    const now = this.clock.now()
    const patch: UpdateOrchestrationSessionPatch = {}

    switch (request.action) {
      case 'pin':
        patch.pinned = true
        break
      case 'unpin':
        patch.pinned = false
        break
      case 'snooze': {
        if (typeof request.snoozedUntil !== 'number' || !Number.isFinite(request.snoozedUntil)) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            'snooze requires a valid future snoozedUntil epoch timestamp'
          )
        }
        if (request.snoozedUntil <= now) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            'snoozedUntil must be in the future'
          )
        }
        patch.snoozedUntil = Math.floor(request.snoozedUntil)
        break
      }
      case 'unsnooze':
        patch.snoozedUntil = null
        break
      case 'settle': {
        const hasQueued = Boolean(await this.adapter.hasQueuedSessionInput?.(sessionId))
        if (target.state === 'working' || hasQueued) {
          patch.pendingSettleOnTurnEnd = true
          patch.settled = false
        } else {
          patch.settled = true
          patch.pendingSettleOnTurnEnd = false
        }
        break
      }
      case 'unsettle':
        patch.settled = false
        patch.pendingSettleOnTurnEnd = false
        break
      case 'archive':
        patch.archived = true
        break
      case 'unarchive':
        patch.archived = false
        break
      case 'mark_unread':
        patch.unread = true
        break
      default:
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Unsupported organize action '${String(request.action)}'`
        )
    }

    const updated = (await this.store.updateSessionMetadata(sessionId, patch)) ?? target
    this.emitSessionUpdated(await this.buildSessionSummary(updated), 'updated')

    return {
      sessionId: updated.sessionId,
      action: request.action,
      pinned: updated.pinned,
      settled: updated.settled,
      archived: updated.archived,
      unread: updated.unread,
      snoozedUntil:
        updated.snoozedUntil !== null && updated.snoozedUntil > now ? updated.snoozedUntil : null,
      pendingSettleOnTurnEnd: updated.pendingSettleOnTurnEnd
    }
  }

  /**
   * L004: Finalizes deferred `settle` on turn completion.
   * Keeps session active if the turn failed or queued follow-ups remain.
   */
  async finalizeTurnOrganization(
    sessionId: string,
    outcome: { failed: boolean; hasQueuedInput?: boolean }
  ): Promise<void> {
    const record = await this.store.getSessionRecord(sessionId)
    if (!record || !record.pendingSettleOnTurnEnd) return
    const queued =
      outcome.hasQueuedInput ?? Boolean(await this.adapter.hasQueuedSessionInput?.(sessionId))
    const shouldSettle = !outcome.failed && !queued
    const updated = await this.store.updateSessionMetadata(sessionId, {
      settled: shouldSettle,
      pendingSettleOnTurnEnd: false
    })
    if (updated) {
      this.emitSessionUpdated(await this.buildSessionSummary(updated), 'updated')
    }
  }

  /**
   * L004: Rename session or regenerate its title from initial conversation context.
   */
  async updateSession(
    caller: OrchestrationCallerContext,
    request: OrchestrationUpdateSessionRequest
  ): Promise<OrchestrationUpdateSessionResult> {
    const sessionId = request.sessionId?.trim() || caller.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for updateSession'
      )
    }
    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(target, caller, `session '${sessionId}' update`)

    let nextTitle: string
    if (request.action === 'rename') {
      const candidate = typeof request.title === 'string' ? request.title.trim() : ''
      if (!candidate || candidate.length > 200) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'rename requires a non-empty title (<= 200 characters)'
        )
      }
      nextTitle = redactOrchestrationText(candidate, this.getSecrets()).text
    } else if (request.action === 'regenerate_title') {
      const messages = await this.store.listConversationMessages(sessionId, { limitRecent: 6 })
      const seeds = messages
        .filter((msg) => msg.content.trim().length > 0)
        .map((msg) => redactOrchestrationText(msg.content.trim(), this.getSecrets()).text)
      const generated = this.adapter.generateTitle
        ? await this.adapter.generateTitle(sessionId, seeds)
        : null
      if (generated && generated.trim()) {
        nextTitle = generated.trim().slice(0, 120)
      } else {
        const firstUser = messages.find((msg) => msg.role === 'user' && msg.content.trim())
        const rawFallback = firstUser?.content.trim() || target.title || 'Session'
        const singleLine = redactOrchestrationText(rawFallback, this.getSecrets())
          .text.replace(/\s+/g, ' ')
          .trim()
        nextTitle = singleLine.length > 72 ? `${singleLine.slice(0, 69)}...` : singleLine
      }
    } else {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Unsupported updateSession action '${String(request.action)}'`
      )
    }

    const updated =
      (await this.store.updateSessionMetadata(sessionId, { title: nextTitle })) ?? target
    this.emitSessionUpdated(await this.buildSessionSummary(updated), 'updated')

    return {
      sessionId,
      action: request.action,
      title: updated.title
    }
  }

  /**
   * L006: Forward 1–8 verified image/file attachments or orchestration artifacts across sessions.
   */
  async sendAttachments(
    caller: OrchestrationCallerContext,
    request: OrchestrationSendAttachmentsRequest
  ): Promise<OrchestrationSendAttachmentsResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for sendAttachments'
      )
    }
    const target = await this.store.getSessionRecord(sessionId)
    if (!target) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.SessionNotFound,
        `Session '${sessionId}' not found`
      )
    }
    this.assertSessionAccessible(target, caller, `session '${sessionId}' sendAttachments`)

    const prepared = await this.validateAndPrepareAttachments(
      target.sessionId,
      target.executorProfileId,
      request.attachments
    )
    const messageBody = request.message?.trim() || 'Forwarded attachments for review.'
    const sendResult = await this.sendSession(caller, {
      sessionId: target.sessionId,
      message: messageBody,
      mode: request.mode ?? 'auto',
      attachments: prepared.attachments,
      ...(request.clientRequestId ? { clientRequestId: request.clientRequestId } : {})
    })
    return {
      sessionId: target.sessionId,
      accepted: sendResult.accepted,
      attachmentCount: prepared.attachments.length,
      runId: sendResult.runId ?? null,
      queueId: sendResult.queueId ?? null,
      degradedToTextRefs: prepared.degradedToTextRefs
    }
  }
}
