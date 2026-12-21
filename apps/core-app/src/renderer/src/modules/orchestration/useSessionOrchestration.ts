import type {
  OrchestrationBoardItem,
  OrchestrationBoardUpdatedPayload,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationEnvironmentLinksRequest,
  OrchestrationEnvironmentLinksResult,
  OrchestrationGetWorktreeDiffRequest,
  OrchestrationGetWorktreeDiffResult,
  OrchestrationInterruptSessionRequest,
  OrchestrationInterruptSessionResult,
  OrchestrationListBoardRequest,
  OrchestrationListSessionsRequest,
  OrchestrationOrganizeSessionRequest,
  OrchestrationOrganizeSessionResult,
  OrchestrationQueueRequest,
  OrchestrationQueueResult,
  OrchestrationReadArtifactRequest,
  OrchestrationReadArtifactResult,
  OrchestrationReclaimFromTerminalRequest,
  OrchestrationReclaimFromTerminalResult,
  OrchestrationScheduleListRequest,
  OrchestrationScheduleListResult,
  OrchestrationSendSessionRequest,
  OrchestrationSendSessionResult,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdatedPayload,
  OrchestrationSpawnSessionRequest,
  OrchestrationSpawnSessionResult,
  OrchestrationTaskRecord,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTransferSessionRequest,
  OrchestrationTransferSessionResult,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateBoardResult,
  OrchestrationUserMessagePayload,
  OrchestrationWorktreeMergeRequest,
  OrchestrationWorktreeMergeResult,
  SessionOrchestrationSdk,
  SessionOrchestrationV2Sdk
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import type { ComputedRef, MaybeRefOrGetter, Ref } from 'vue'
import { useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { useSessionOrchestrationSdk } from '@talex-touch/utils/renderer'
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, toValue, watch } from 'vue'
import { createRendererLogger } from '~/utils/renderer-log'

const orchestrationLog = createRendererLogger('SessionOrchestration')

export interface UseSessionOrchestrationOptions {
  /** Gates all SDK calls and push subscriptions; when false, idle cost is zero. */
  enabled?: MaybeRefOrGetter<boolean>
  /** Optional project scope filter for sessions. */
  projectId?: MaybeRefOrGetter<string | null | undefined>
  /** Optional root run-group scope filter. */
  rootRunGroupId?: MaybeRefOrGetter<string | null | undefined>
  /** Optional parent session scope filter. */
  parentSessionId?: MaybeRefOrGetter<string | null | undefined>
  /** Optional whiteboard scope id (defaults to active projectId or parentSessionId). */
  boardScopeId?: MaybeRefOrGetter<string | undefined>
  /** Optional environment filter (defaults to host default, i.e. `'local'`). */
  environmentId?: MaybeRefOrGetter<string | undefined>
  /** Whether to load immediately when enabled becomes true. Defaults to `true`. */
  autoLoad?: boolean
  /** Injectable SDK for isolated unit tests. */
  sdk?: SessionOrchestrationSdk
  /** Optional extended v2 Host SDK for queue, organize, interrupt, worktree-merge, schedules & environments. */
  v2Sdk?: SessionOrchestrationV2Sdk
}

export interface UseSessionOrchestrationReturn {
  capabilities: Readonly<Ref<OrchestrationCapabilitiesSnapshot | null>>
  sessions: Readonly<Ref<OrchestrationSessionSummary[]>>
  tasks: Readonly<Ref<OrchestrationTaskRecord[]>>
  boardItems: Readonly<Ref<OrchestrationBoardItem[]>>
  loading: Readonly<Ref<boolean>>
  refreshing: Readonly<Ref<boolean>>
  showSkeleton: Readonly<Ref<boolean>>
  error: Readonly<Ref<string | null>>
  activeSessions: ComputedRef<OrchestrationSessionSummary[]>
  workingCount: ComputedRef<number>
  waitingHumanCount: ComputedRef<number>
  activeSessionCount: ComputedRef<number>
  subSessions: ComputedRef<OrchestrationSessionSummary[]>
  refresh: (override?: OrchestrationListSessionsRequest) => Promise<void>
  spawnSession: (
    request: OrchestrationSpawnSessionRequest
  ) => Promise<OrchestrationSpawnSessionResult>
  sendSession: (request: OrchestrationSendSessionRequest) => Promise<OrchestrationSendSessionResult>
  cancelTask: (request: OrchestrationCancelTaskRequest) => Promise<OrchestrationCancelTaskResult>
  transferSession: (
    request: OrchestrationTransferSessionRequest
  ) => Promise<OrchestrationTransferSessionResult>
  updateBoard: (request: OrchestrationUpdateBoardRequest) => Promise<OrchestrationUpdateBoardResult>
  readArtifact: (
    request: OrchestrationReadArtifactRequest
  ) => Promise<OrchestrationReadArtifactResult>
  getWorktreeDiff: (
    request: OrchestrationGetWorktreeDiffRequest
  ) => Promise<OrchestrationGetWorktreeDiffResult>
  /** Extended Orchestration v2 controls (available when `v2Sdk` is mounted). */
  userMessages: Readonly<Ref<OrchestrationUserMessagePayload[]>>
  queueSession: (request: OrchestrationQueueRequest) => Promise<OrchestrationQueueResult>
  interruptSession: (
    request: OrchestrationInterruptSessionRequest
  ) => Promise<OrchestrationInterruptSessionResult>
  organizeSession: (
    request: OrchestrationOrganizeSessionRequest
  ) => Promise<OrchestrationOrganizeSessionResult>
  mergeWorktree: (
    request: OrchestrationWorktreeMergeRequest
  ) => Promise<OrchestrationWorktreeMergeResult>
  reclaimFromTerminal: (
    request: OrchestrationReclaimFromTerminalRequest
  ) => Promise<OrchestrationReclaimFromTerminalResult>
  listSchedules: (
    request?: OrchestrationScheduleListRequest
  ) => Promise<OrchestrationScheduleListResult>
  listEnvironments: (
    request?: OrchestrationEnvironmentLinksRequest
  ) => Promise<OrchestrationEnvironmentLinksResult>
  dispose: () => void
}

function boardItemIdentity(item: Pick<OrchestrationBoardItem, 'scopeId' | 'key'>): string {
  return `${item.scopeId}::${item.key}`
}

function sortSessionsByRecency(
  list: readonly OrchestrationSessionSummary[]
): OrchestrationSessionSummary[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
}

function sortTasksByRecency(list: readonly OrchestrationTaskRecord[]): OrchestrationTaskRecord[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
}

function sortBoardByRecency(list: readonly OrchestrationBoardItem[]): OrchestrationBoardItem[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt)
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  if (typeof err === 'string' && err.trim()) return err.trim()
  return 'ORCHESTRATION_REQUEST_FAILED'
}

/**
 * Pure push + on-demand renderer state mirror for Tuffer Session Orchestration v1.
 *
 * Maintains 0 Hz background polling: state arrives from explicit `refresh()` calls and
 * `SessionOrchestrationEvents.push.*` updates, with automatic subscription cleanup when disabled
 * or disposed.
 */
export function useSessionOrchestration(
  options: UseSessionOrchestrationOptions = {}
): UseSessionOrchestrationReturn {
  const autoLoad = options.autoLoad ?? true

  let resolvedSdk: SessionOrchestrationSdk | null = options.sdk ?? null
  function getSdk(): SessionOrchestrationSdk {
    if (!resolvedSdk) {
      resolvedSdk = useSessionOrchestrationSdk()
    }
    return resolvedSdk
  }

  const capabilities = shallowRef<OrchestrationCapabilitiesSnapshot | null>(null)
  const sessions = ref<OrchestrationSessionSummary[]>([])
  const tasks = ref<OrchestrationTaskRecord[]>([])
  const boardItems = ref<OrchestrationBoardItem[]>([])
  const userMessages = ref<OrchestrationUserMessagePayload[]>([])
  const loading = ref(false)
  const refreshing = ref(false)
  const error = ref<string | null>(null)
  const hasLoadedOnce = ref(false)

  const initialLoading = computed(() => loading.value && !hasLoadedOnce.value)
  const showSkeleton = useDeferredLoading(initialLoading)

  const isEnabled = computed(() => toValue(options.enabled) ?? true)

  const activeSessions = computed(() =>
    sessions.value.filter(
      (session) => session.state === 'working' || session.state === 'waiting_human'
    )
  )
  const workingCount = computed(
    () => sessions.value.filter((session) => session.state === 'working').length
  )
  const waitingHumanCount = computed(
    () => sessions.value.filter((session) => session.state === 'waiting_human').length
  )
  const activeSessionCount = computed(() => activeSessions.value.length)
  const subSessions = computed(() =>
    sessions.value.filter((session) => session.role !== 'lead' || Boolean(session.parentSessionId))
  )

  let refreshGeneration = 0
  let pushSeq = 0
  const sessionPushSeq = new Map<string, number>()
  const taskPushSeq = new Map<string, number>()
  const boardPushSeq = new Map<string, number>()
  const removedSessionSeq = new Map<string, number>()
  let disposed = false
  let pushDisposers: Array<() => void> = []

  function matchesSessionScope(session: OrchestrationSessionSummary): boolean {
    const projectFilter = toValue(options.projectId)
    if (projectFilter && session.projectId && session.projectId !== projectFilter) {
      return false
    }
    const runGroupFilter = toValue(options.rootRunGroupId)
    if (runGroupFilter && session.rootRunGroupId && session.rootRunGroupId !== runGroupFilter) {
      return false
    }
    const parentFilter = toValue(options.parentSessionId)
    if (
      parentFilter &&
      session.parentSessionId !== parentFilter &&
      session.sessionId !== parentFilter
    ) {
      return false
    }
    const envFilter = toValue(options.environmentId)
    if (envFilter && session.environmentId !== envFilter) {
      return false
    }
    return true
  }

  function isIncomingSessionStale(
    existing: OrchestrationSessionSummary,
    incoming: OrchestrationSessionSummary
  ): boolean {
    if (
      typeof existing.summaryRevision === 'number' &&
      typeof incoming.summaryRevision === 'number'
    ) {
      if (incoming.summaryRevision !== existing.summaryRevision) {
        return incoming.summaryRevision < existing.summaryRevision
      }
    }
    return incoming.updatedAt < existing.updatedAt
  }

  function isSnapshotSessionStrictlyNewer(
    pushed: OrchestrationSessionSummary,
    snapshot: OrchestrationSessionSummary
  ): boolean {
    if (
      typeof pushed.summaryRevision === 'number' &&
      typeof snapshot.summaryRevision === 'number'
    ) {
      if (snapshot.summaryRevision !== pushed.summaryRevision) {
        return snapshot.summaryRevision > pushed.summaryRevision
      }
    }
    return snapshot.updatedAt > pushed.updatedAt
  }

  function applySessionUpdate(payload: OrchestrationSessionUpdatedPayload): void {
    if (disposed || !isEnabled.value) return
    const next = payload.session
    if (!next?.sessionId) return
    if (payload.reason === 'removed' || !matchesSessionScope(next)) {
      pushSeq += 1
      removedSessionSeq.set(next.sessionId, pushSeq)
      sessionPushSeq.set(next.sessionId, pushSeq)
      sessions.value = sessions.value.filter((entry) => entry.sessionId !== next.sessionId)
      return
    }
    const existingIndex = sessions.value.findIndex((entry) => entry.sessionId === next.sessionId)
    const existing = existingIndex >= 0 ? sessions.value[existingIndex] : undefined
    if (existing && isIncomingSessionStale(existing, next)) {
      return
    }
    pushSeq += 1
    removedSessionSeq.delete(next.sessionId)
    sessionPushSeq.set(next.sessionId, pushSeq)
    if (existingIndex >= 0) {
      const copy = [...sessions.value]
      copy.splice(existingIndex, 1, next)
      sessions.value = sortSessionsByRecency(copy)
    } else {
      sessions.value = sortSessionsByRecency([next, ...sessions.value])
    }
  }

  function applyTaskUpdate(payload: OrchestrationTaskUpdatedPayload): void {
    if (disposed || !isEnabled.value) return
    const next = payload.task
    if (!next?.id) return
    const existingIndex = tasks.value.findIndex((entry) => entry.id === next.id)
    const existing = existingIndex >= 0 ? tasks.value[existingIndex] : undefined
    if (existing && next.updatedAt < existing.updatedAt) {
      return
    }
    pushSeq += 1
    taskPushSeq.set(next.id, pushSeq)
    if (existingIndex >= 0) {
      const copy = [...tasks.value]
      copy.splice(existingIndex, 1, next)
      tasks.value = sortTasksByRecency(copy)
    } else {
      tasks.value = sortTasksByRecency([next, ...tasks.value])
    }
  }

  function applyBoardUpdate(payload: OrchestrationBoardUpdatedPayload): void {
    if (disposed || !isEnabled.value) return
    const next = payload.item
    if (!next?.scopeId || !next?.key) return
    const scopeFilter = resolveBoardScopeId()
    if (scopeFilter && next.scopeId !== scopeFilter) return
    const id = boardItemIdentity(next)
    const existingIndex = boardItems.value.findIndex((entry) => boardItemIdentity(entry) === id)
    const existing = existingIndex >= 0 ? boardItems.value[existingIndex] : undefined
    if (existing && next.updatedAt < existing.updatedAt) {
      return
    }
    pushSeq += 1
    boardPushSeq.set(id, pushSeq)
    if (existingIndex >= 0) {
      const copy = [...boardItems.value]
      copy.splice(existingIndex, 1, next)
      boardItems.value = sortBoardByRecency(copy)
    } else {
      boardItems.value = sortBoardByRecency([next, ...boardItems.value])
    }
  }

  function mergeTimestampedSnapshot<T extends { updatedAt: number }>(
    current: readonly T[],
    incoming: readonly T[],
    getId: (item: T) => string,
    pushedSeqMap: ReadonlyMap<string, number>,
    startedAtPushSeq: number,
    removedSeqMap?: ReadonlyMap<string, number>,
    isSnapshotStrictlyNewer?: (pushed: T, snapshot: T) => boolean
  ): T[] {
    const merged = new Map<string, T>()
    for (const existing of current) {
      const id = getId(existing)
      if ((pushedSeqMap.get(id) ?? 0) > startedAtPushSeq) {
        merged.set(id, existing)
      }
    }
    for (const item of incoming) {
      const id = getId(item)
      if (removedSeqMap && (removedSeqMap.get(id) ?? 0) > startedAtPushSeq) {
        continue
      }
      const existing = merged.get(id)
      // Every entry already in `merged` arrived via live push after `startedAtPushSeq`, so keep it
      // unless the snapshot is strictly newer (using `summaryRevision` when available so projected
      // inbox/task/handoff updates at the same `updatedAt` still win cleanly).
      const snapshotWins =
        !existing ||
        (isSnapshotStrictlyNewer
          ? isSnapshotStrictlyNewer(existing, item)
          : item.updatedAt > existing.updatedAt)
      if (!snapshotWins) {
        continue
      }
      merged.set(id, item)
    }
    return Array.from(merged.values())
  }

  function resolveBoardScopeId(): string | undefined {
    const explicit = toValue(options.boardScopeId)?.trim()
    if (explicit) return explicit
    const project = toValue(options.projectId)?.trim()
    if (project) return project
    return undefined
  }

  function unsubscribePushes(): void {
    for (const disposeListener of pushDisposers.splice(0)) {
      disposeListener()
    }
  }

  function subscribePushes(): void {
    if (disposed || pushDisposers.length > 0 || !isEnabled.value) return
    const sdk = getSdk()
    pushDisposers = [
      sdk.onSessionUpdated(applySessionUpdate),
      sdk.onTaskUpdated(applyTaskUpdate),
      sdk.onBoardUpdated(applyBoardUpdate)
    ]
    if (options.v2Sdk?.onUserMessage) {
      pushDisposers.push(
        options.v2Sdk.onUserMessage((payload) => {
          if (disposed || !isEnabled.value) return
          userMessages.value = [...userMessages.value.slice(-49), payload]
        })
      )
    }
  }

  function buildSessionsRequest(
    override?: OrchestrationListSessionsRequest
  ): OrchestrationListSessionsRequest {
    const projectId = toValue(options.projectId) ?? undefined
    const rootRunGroupId = toValue(options.rootRunGroupId) ?? undefined
    const parentSessionId = toValue(options.parentSessionId) ?? undefined
    const environmentId = toValue(options.environmentId) ?? undefined
    return {
      ...(projectId ? { projectId } : {}),
      ...(rootRunGroupId ? { rootRunGroupId } : {}),
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(override ?? {})
    }
  }

  async function refresh(override?: OrchestrationListSessionsRequest): Promise<void> {
    if (disposed || !isEnabled.value) return
    const generation = ++refreshGeneration
    const startedAtPushSeq = pushSeq
    const isInitial = !hasLoadedOnce.value
    if (isInitial) {
      loading.value = true
    } else {
      refreshing.value = true
    }
    error.value = null

    try {
      const sdk = getSdk()
      const envId = toValue(options.environmentId) ?? undefined
      const sessionsRequest = buildSessionsRequest(override)
      const boardScope = resolveBoardScopeId()
      const boardRequest: OrchestrationListBoardRequest | undefined = boardScope
        ? { scopeId: boardScope }
        : undefined

      const [capResult, sessionResult, boardResult] = await Promise.all([
        sdk.getCapabilities(envId ? { environmentId: envId } : undefined),
        sdk.listSessions(sessionsRequest),
        sdk.listBoard(boardRequest)
      ])

      if (disposed || generation !== refreshGeneration || !isEnabled.value) return

      capabilities.value = capResult
      sessions.value = sortSessionsByRecency(
        mergeTimestampedSnapshot(
          sessions.value,
          sessionResult.sessions ?? [],
          (entry) => entry.sessionId,
          sessionPushSeq,
          startedAtPushSeq,
          removedSessionSeq,
          isSnapshotSessionStrictlyNewer
        )
      )
      tasks.value = sortTasksByRecency(
        mergeTimestampedSnapshot(
          tasks.value,
          sessionResult.tasks ?? [],
          (entry) => entry.id,
          taskPushSeq,
          startedAtPushSeq
        )
      )
      boardItems.value = sortBoardByRecency(
        mergeTimestampedSnapshot(
          boardItems.value,
          boardResult.items ?? [],
          boardItemIdentity,
          boardPushSeq,
          startedAtPushSeq
        )
      )
      hasLoadedOnce.value = true
    } catch (err) {
      if (disposed || generation !== refreshGeneration) return
      const message = extractErrorMessage(err)
      error.value = message
      orchestrationLog.warn('Failed to refresh session orchestration state', message)
    } finally {
      if (generation === refreshGeneration) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  async function spawnSession(
    request: OrchestrationSpawnSessionRequest
  ): Promise<OrchestrationSpawnSessionResult> {
    const result = await getSdk().spawnSession(request)
    if (!disposed && result.session) {
      applySessionUpdate({ session: result.session, reason: 'created' })
    }
    return result
  }

  async function sendSession(
    request: OrchestrationSendSessionRequest
  ): Promise<OrchestrationSendSessionResult> {
    return await getSdk().sendSession(request)
  }

  async function cancelTask(
    request: OrchestrationCancelTaskRequest
  ): Promise<OrchestrationCancelTaskResult> {
    const result = await getSdk().cancelTask(request)
    if (!disposed && result.cancelledTaskIds.length > 0) {
      const cancelled = new Set(result.cancelledTaskIds)
      const now = Date.now()
      tasks.value = tasks.value.map((task) =>
        cancelled.has(task.id)
          ? { ...task, status: 'cancelled', updatedAt: now, completedAt: now }
          : task
      )
    }
    return result
  }

  async function transferSession(
    request: OrchestrationTransferSessionRequest
  ): Promise<OrchestrationTransferSessionResult> {
    return await getSdk().transferSession(request)
  }

  async function updateBoard(
    request: OrchestrationUpdateBoardRequest
  ): Promise<OrchestrationUpdateBoardResult> {
    const result = await getSdk().updateBoard(request)
    if (!disposed && result.ok && result.item) {
      applyBoardUpdate({ item: result.item, reason: 'updated' })
    }
    return result
  }

  async function readArtifact(
    request: OrchestrationReadArtifactRequest
  ): Promise<OrchestrationReadArtifactResult> {
    return await getSdk().readArtifact(request)
  }

  async function getWorktreeDiff(
    request: OrchestrationGetWorktreeDiffRequest
  ): Promise<OrchestrationGetWorktreeDiffResult> {
    const sdk = getSdk()
    if (!sdk.getWorktreeDiff) {
      throw new Error('ORCHESTRATION_WORKTREE_DIFF_UNAVAILABLE')
    }
    return await sdk.getWorktreeDiff(request)
  }

  function requireV2Sdk(): SessionOrchestrationV2Sdk {
    if (!options.v2Sdk) {
      throw new Error('ORCHESTRATION_V2_SDK_UNAVAILABLE')
    }
    return options.v2Sdk
  }

  async function queueSession(
    request: OrchestrationQueueRequest
  ): Promise<OrchestrationQueueResult> {
    return await requireV2Sdk().queue(request)
  }

  async function interruptSession(
    request: OrchestrationInterruptSessionRequest
  ): Promise<OrchestrationInterruptSessionResult> {
    return await requireV2Sdk().interruptSession(request)
  }

  async function organizeSession(
    request: OrchestrationOrganizeSessionRequest
  ): Promise<OrchestrationOrganizeSessionResult> {
    return await requireV2Sdk().organizeSession(request)
  }

  async function mergeWorktree(
    request: OrchestrationWorktreeMergeRequest
  ): Promise<OrchestrationWorktreeMergeResult> {
    return await requireV2Sdk().worktreeMerge(request)
  }

  async function reclaimFromTerminal(
    request: OrchestrationReclaimFromTerminalRequest
  ): Promise<OrchestrationReclaimFromTerminalResult> {
    return await requireV2Sdk().reclaimFromTerminal(request)
  }

  async function listSchedules(
    request?: OrchestrationScheduleListRequest
  ): Promise<OrchestrationScheduleListResult> {
    return await requireV2Sdk().listSchedules(request)
  }

  async function listEnvironments(
    request?: OrchestrationEnvironmentLinksRequest
  ): Promise<OrchestrationEnvironmentLinksResult> {
    return await requireV2Sdk().listEnvironments(request)
  }

  function resetState(): void {
    refreshGeneration += 1
    sessionPushSeq.clear()
    taskPushSeq.clear()
    boardPushSeq.clear()
    removedSessionSeq.clear()
    capabilities.value = null
    sessions.value = []
    tasks.value = []
    boardItems.value = []
    userMessages.value = []
    loading.value = false
    refreshing.value = false
    error.value = null
    hasLoadedOnce.value = false
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    refreshGeneration += 1
    unsubscribePushes()
  }

  watch(
    isEnabled,
    (active) => {
      if (disposed) return
      if (!active) {
        unsubscribePushes()
        resetState()
        return
      }
      subscribePushes()
      if (autoLoad) {
        void refresh()
      }
    },
    { immediate: true }
  )

  watch(
    () => [
      toValue(options.projectId),
      toValue(options.rootRunGroupId),
      toValue(options.parentSessionId),
      toValue(options.boardScopeId),
      toValue(options.environmentId)
    ],
    () => {
      if (disposed || !isEnabled.value || !autoLoad) return
      void refresh()
    }
  )

  if (getCurrentScope()) {
    onScopeDispose(dispose)
  }

  return {
    capabilities: computed(() => capabilities.value),
    sessions: computed(() => sessions.value),
    tasks: computed(() => tasks.value),
    boardItems: computed(() => boardItems.value),
    loading: computed(() => loading.value),
    refreshing: computed(() => refreshing.value),
    showSkeleton: computed(() => showSkeleton.value),
    error: computed(() => error.value),
    activeSessions,
    workingCount,
    waitingHumanCount,
    activeSessionCount,
    subSessions,
    refresh,
    spawnSession,
    sendSession,
    cancelTask,
    transferSession,
    updateBoard,
    readArtifact,
    getWorktreeDiff,
    userMessages: computed(() => userMessages.value),
    queueSession,
    interruptSession,
    organizeSession,
    mergeWorktree,
    reclaimFromTerminal,
    listSchedules,
    listEnvironments,
    dispose
  }
}
