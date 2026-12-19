import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationAnswerInboxQuestionResult,
  OrchestrationCancelTaskRequest,
  OrchestrationCancelTaskResult,
  OrchestrationExtendBudgetRequest,
  OrchestrationExtendBudgetResult,
  OrchestrationInboxBudgetPayload,
  OrchestrationInboxItem,
  OrchestrationInboxPermissionPayload,
  OrchestrationInboxQuestionPayload,
  OrchestrationInboxUpdatedPayload,
  OrchestrationListInboxRequest,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationResolvePermissionApprovalResult,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWithdrawInboxQuestionResult,
  SessionOrchestrationSdk
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import type { ComputedRef, MaybeRefOrGetter, Ref } from 'vue'
import { useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { useSessionOrchestrationSdk } from '@talex-touch/utils/renderer'
import { computed, getCurrentScope, onScopeDispose, ref, toValue, watch } from 'vue'
import { createRendererLogger } from '~/utils/renderer-log'

const inboxLog = createRendererLogger('HumanInbox')

export interface PermissionApprovalInboxItem extends OrchestrationInboxItem {
  kind: 'permission_approval'
  payload: OrchestrationInboxPermissionPayload
}

export interface HumanQuestionInboxItem extends OrchestrationInboxItem {
  kind: 'human_question'
  payload: OrchestrationInboxQuestionPayload
}

export interface BudgetEscalationInboxItem extends OrchestrationInboxItem {
  kind: 'budget_escalation'
  payload: OrchestrationInboxBudgetPayload
}

export interface UseHumanInboxOptions {
  /** Gates SDK calls and push subscriptions; when false, idle cost is zero. */
  enabled?: MaybeRefOrGetter<boolean>
  /** Optional session filter. */
  sessionId?: MaybeRefOrGetter<string | null | undefined>
  /** Page size for pending-first pagination. Defaults to `50`. */
  pageSize?: number
  /** Whether to load immediately when enabled becomes true. Defaults to `true`. */
  autoLoad?: boolean
  /** Injectable SDK for isolated unit tests. */
  sdk?: SessionOrchestrationSdk
}

export interface UseHumanInboxReturn {
  items: Readonly<Ref<OrchestrationInboxItem[]>>
  /** High-risk permission confirmations (display & host-card link only; NEVER auto-approved). */
  permissionApprovals: ComputedRef<PermissionApprovalInboxItem[]>
  /** Blocking/non-blocking questions posed by sub-sessions (`tuff_worker_ask`). */
  humanQuestions: ComputedRef<HumanQuestionInboxItem[]>
  /** Run-group safety-budget escalations awaiting human extend or cancel. */
  budgetEscalations: ComputedRef<BudgetEscalationInboxItem[]>
  pendingCount: ComputedRef<number>
  hasMore: Readonly<Ref<boolean>>
  loadingMore: Readonly<Ref<boolean>>
  totalCount: Readonly<Ref<number>>
  loading: Readonly<Ref<boolean>>
  refreshing: Readonly<Ref<boolean>>
  showSkeleton: Readonly<Ref<boolean>>
  error: Readonly<Ref<string | null>>
  submittingIds: Readonly<Ref<ReadonlySet<string>>>
  refresh: (override?: OrchestrationListInboxRequest) => Promise<void>
  loadMore: () => Promise<void>
  answerQuestion: (
    request: OrchestrationAnswerInboxQuestionRequest
  ) => Promise<OrchestrationAnswerInboxQuestionResult>
  withdrawQuestion: (
    request: OrchestrationWithdrawInboxQuestionRequest
  ) => Promise<OrchestrationWithdrawInboxQuestionResult>
  resolvePermissionApproval: (
    request: OrchestrationResolvePermissionApprovalRequest
  ) => Promise<OrchestrationResolvePermissionApprovalResult>
  extendBudget: (
    request: OrchestrationExtendBudgetRequest
  ) => Promise<OrchestrationExtendBudgetResult>
  cancelTask: (request: OrchestrationCancelTaskRequest) => Promise<OrchestrationCancelTaskResult>
  dispose: () => void
}

function sortInboxItems(items: readonly OrchestrationInboxItem[]): OrchestrationInboxItem[] {
  return [...items].sort((a, b) => {
    const aPending = a.status === 'pending' ? 0 : 1
    const bPending = b.status === 'pending' ? 0 : 1
    if (aPending !== bPending) return aPending - bPending
    return b.createdAt - a.createdAt || a.id.localeCompare(b.id)
  })
}

/**
 * Revision/freshness comparison preventing stale snapshots or out-of-order push events from
 * rolling an already-resolved inbox item back to `pending` or to an earlier resolution timestamp.
 */
function shouldAcceptInboxItem(
  existing: OrchestrationInboxItem | undefined,
  incoming: OrchestrationInboxItem
): boolean {
  if (!existing) return true
  if (existing.status !== 'pending' && incoming.status === 'pending') {
    return false
  }
  if (existing.status === 'pending' && incoming.status !== 'pending') {
    return true
  }
  const existingTs = existing.resolvedAt ?? existing.createdAt
  const incomingTs = incoming.resolvedAt ?? incoming.createdAt
  return incomingTs >= existingTs
}

function isPermissionApprovalItem(
  item: OrchestrationInboxItem
): item is PermissionApprovalInboxItem {
  return item.kind === 'permission_approval'
}

function isHumanQuestionItem(item: OrchestrationInboxItem): item is HumanQuestionInboxItem {
  return item.kind === 'human_question'
}

function isBudgetEscalationItem(item: OrchestrationInboxItem): item is BudgetEscalationInboxItem {
  return item.kind === 'budget_escalation'
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  if (typeof err === 'string' && err.trim()) return err.trim()
  return 'HUMAN_INBOX_REQUEST_FAILED'
}

/**
 * Unified Human Inbox renderer state composable.
 *
 * Strictly partitions high-risk `permission_approval` entries (display & host confirmation link
 * only — never auto-approved), `human_question` entries (`answerQuestion` / `withdrawQuestion`),
 * and `budget_escalation` entries (`extendBudget` / `cancelTask`). Pure push + on-demand refresh
 * with 0 Hz background polling.
 */
export function useHumanInbox(options: UseHumanInboxOptions = {}): UseHumanInboxReturn {
  const autoLoad = options.autoLoad ?? true
  const pageSize =
    typeof options.pageSize === 'number' &&
    Number.isFinite(options.pageSize) &&
    options.pageSize > 0
      ? Math.min(200, Math.floor(options.pageSize))
      : 50

  let resolvedSdk: SessionOrchestrationSdk | null = options.sdk ?? null
  function getSdk(): SessionOrchestrationSdk {
    if (!resolvedSdk) {
      resolvedSdk = useSessionOrchestrationSdk()
    }
    return resolvedSdk
  }

  const items = ref<OrchestrationInboxItem[]>([])
  const serverPendingCount = ref<number | null>(null)
  const totalCount = ref(0)
  const hasMore = ref(false)
  const loadingMore = ref(false)
  const nextOffset = ref<number | null>(null)
  const nextCursor = ref<string | null>(null)
  const loading = ref(false)
  const refreshing = ref(false)
  const error = ref<string | null>(null)
  const hasLoadedOnce = ref(false)
  const submittingIds = ref<Set<string>>(new Set())

  let refreshGeneration = 0
  let pushSeq = 0
  const pushedAtSeqById = new Map<string, number>()
  const deferredSnapshotWhileSubmitting = new Set<string>()
  let lastRequestFilter: OrchestrationListInboxRequest | undefined

  const initialLoading = computed(() => loading.value && !hasLoadedOnce.value)
  const showSkeleton = useDeferredLoading(initialLoading)
  const isEnabled = computed(() => toValue(options.enabled) ?? true)

  const permissionApprovals = computed<PermissionApprovalInboxItem[]>(() =>
    items.value.filter(isPermissionApprovalItem)
  )
  const humanQuestions = computed<HumanQuestionInboxItem[]>(() =>
    items.value.filter(isHumanQuestionItem)
  )
  const budgetEscalations = computed<BudgetEscalationInboxItem[]>(() =>
    items.value.filter(isBudgetEscalationItem)
  )

  const pendingCount = computed(() => {
    const localPending = items.value.filter((item) => item.status === 'pending').length
    const sessionFilter = toValue(options.sessionId)
    if (sessionFilter || serverPendingCount.value === null) return localPending
    return Math.max(serverPendingCount.value, localPending)
  })

  let authoritativeCountSeq = 0
  let disposed = false
  let disposePush: (() => void) | null = null

  function setSubmitting(id: string, active: boolean): void {
    const next = new Set(submittingIds.value)
    if (active) next.add(id)
    else next.delete(id)
    submittingIds.value = next
  }

  function upsertItem(next: OrchestrationInboxItem, fromPush = false): void {
    const sessionFilter = toValue(options.sessionId)
    if (sessionFilter && next.sessionId !== sessionFilter) return
    const index = items.value.findIndex((entry) => entry.id === next.id)
    const existing = index >= 0 ? items.value[index] : undefined
    if (!shouldAcceptInboxItem(existing, next)) return
    if (fromPush) {
      pushSeq += 1
      pushedAtSeqById.set(next.id, pushSeq)
    }
    if (index >= 0) {
      const copy = [...items.value]
      copy.splice(index, 1, next)
      items.value = sortInboxItems(copy)
    } else {
      items.value = sortInboxItems([next, ...items.value])
    }
  }

  function mergeSnapshotItems(
    snapshotItems: readonly OrchestrationInboxItem[],
    startedAtPushSeq: number,
    append: boolean
  ): void {
    const mergedById = new Map<string, OrchestrationInboxItem>()
    if (append) {
      for (const existing of items.value) {
        mergedById.set(existing.id, existing)
      }
    } else {
      for (const existing of items.value) {
        const pushedAt = pushedAtSeqById.get(existing.id) ?? 0
        if (pushedAt > startedAtPushSeq || submittingIds.value.has(existing.id)) {
          mergedById.set(existing.id, existing)
        }
      }
    }
    for (const incoming of snapshotItems) {
      const current = mergedById.get(incoming.id)
      // Defer tentative non-pending statuses seen by an interleaved refresh while a submission is
      // still in flight (e.g. host stores `answered` before `onQuestionAnswered` fails & reopens).
      if (
        submittingIds.value.has(incoming.id) &&
        current?.status === 'pending' &&
        incoming.status !== 'pending'
      ) {
        deferredSnapshotWhileSubmitting.add(incoming.id)
        continue
      }
      const pushedAt = pushedAtSeqById.get(incoming.id) ?? 0
      if (current && pushedAt > startedAtPushSeq) {
        // Keep the live push unless the snapshot is strictly newer (e.g. settled a pending item or
        // carries a strictly greater timestamp — protects same-ms push transitions).
        const strictlyNewer =
          (current.status === 'pending' && incoming.status !== 'pending') ||
          (current.status === incoming.status &&
            (incoming.resolvedAt ?? incoming.createdAt) > (current.resolvedAt ?? current.createdAt))
        if (!strictlyNewer) {
          continue
        }
      }
      if (!current || shouldAcceptInboxItem(current, incoming)) {
        mergedById.set(incoming.id, incoming)
      }
    }
    items.value = sortInboxItems(Array.from(mergedById.values()))
  }

  function applyInboxPush(payload: OrchestrationInboxUpdatedPayload): void {
    if (disposed || !isEnabled.value) return
    const sessionFilter = toValue(options.sessionId)
    if (payload.item?.id) {
      upsertItem(payload.item, true)
    }
    if (
      !sessionFilter &&
      typeof payload.pendingCount === 'number' &&
      Number.isFinite(payload.pendingCount)
    ) {
      serverPendingCount.value = Math.max(0, Math.floor(payload.pendingCount))
      authoritativeCountSeq += 1
    }
  }

  function unsubscribePush(): void {
    disposePush?.()
    disposePush = null
  }

  function subscribePush(): void {
    if (disposed || disposePush || !isEnabled.value) return
    disposePush = getSdk().onInboxUpdated(applyInboxPush)
  }

  async function refresh(override?: OrchestrationListInboxRequest): Promise<void> {
    if (disposed || !isEnabled.value) return
    const generation = ++refreshGeneration
    const startedAtPushSeq = pushSeq
    loadingMore.value = false
    const isInitial = !hasLoadedOnce.value
    if (isInitial) {
      loading.value = true
    } else {
      refreshing.value = true
    }
    error.value = null
    lastRequestFilter = override

    try {
      const sessionId = toValue(options.sessionId) ?? undefined
      const request: OrchestrationListInboxRequest = {
        ...(sessionId ? { sessionId } : {}),
        ...(override ?? {}),
        ...(override?.limit !== undefined ? {} : pageSize !== 50 ? { limit: pageSize } : {})
      }
      const result = await getSdk().listInbox(request)
      if (disposed || generation !== refreshGeneration || !isEnabled.value) return
      const fetched = result.items ?? []
      mergeSnapshotItems(fetched, startedAtPushSeq, false)
      totalCount.value =
        typeof result.totalCount === 'number' && Number.isFinite(result.totalCount)
          ? Math.max(items.value.length, Math.floor(result.totalCount))
          : items.value.length
      hasMore.value = result.hasMore === true
      nextCursor.value =
        result.hasMore === true &&
        typeof result.nextCursor === 'string' &&
        result.nextCursor.trim().length > 0
          ? result.nextCursor.trim()
          : null
      nextOffset.value =
        typeof result.nextOffset === 'number' && Number.isFinite(result.nextOffset)
          ? result.nextOffset
          : result.hasMore === true
            ? fetched.length
            : null
      if (pushSeq === startedAtPushSeq) {
        serverPendingCount.value = sessionId
          ? null
          : typeof result.pendingCount === 'number' && Number.isFinite(result.pendingCount)
            ? Math.max(0, Math.floor(result.pendingCount))
            : items.value.filter((item) => item.status === 'pending').length
        if (!sessionId) {
          authoritativeCountSeq += 1
        }
      }
      hasLoadedOnce.value = true
    } catch (err) {
      if (disposed || generation !== refreshGeneration) return
      const message = extractErrorMessage(err)
      error.value = message
      inboxLog.warn('Failed to refresh human inbox', message)
    } finally {
      if (generation === refreshGeneration) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  async function loadMore(): Promise<void> {
    if (
      disposed ||
      !isEnabled.value ||
      loading.value ||
      refreshing.value ||
      loadingMore.value ||
      !hasMore.value
    ) {
      return
    }
    const cursor = nextCursor.value
    const offset = nextOffset.value
    if (cursor === null && offset === null) return
    const generation = refreshGeneration
    const startedAtPushSeq = pushSeq
    loadingMore.value = true
    error.value = null
    try {
      const sessionId = toValue(options.sessionId) ?? undefined
      const request: OrchestrationListInboxRequest = {
        ...(sessionId ? { sessionId } : {}),
        ...(lastRequestFilter ?? {}),
        limit: lastRequestFilter?.limit ?? pageSize,
        ...(cursor !== null ? { cursor } : { offset: offset! })
      }
      const result = await getSdk().listInbox(request)
      if (disposed || generation !== refreshGeneration || !isEnabled.value) return
      const fetched = result.items ?? []
      mergeSnapshotItems(fetched, startedAtPushSeq, true)
      totalCount.value =
        typeof result.totalCount === 'number' && Number.isFinite(result.totalCount)
          ? Math.max(items.value.length, Math.floor(result.totalCount))
          : items.value.length
      hasMore.value = result.hasMore === true
      nextCursor.value =
        result.hasMore === true &&
        typeof result.nextCursor === 'string' &&
        result.nextCursor.trim().length > 0
          ? result.nextCursor.trim()
          : null
      nextOffset.value =
        typeof result.nextOffset === 'number' && Number.isFinite(result.nextOffset)
          ? result.nextOffset
          : result.hasMore === true
            ? (offset ?? items.value.length) + fetched.length
            : null
    } catch (err) {
      if (disposed || generation !== refreshGeneration) return
      const message = extractErrorMessage(err)
      error.value = message
      inboxLog.warn('Failed to load more human inbox items', message)
    } finally {
      if (generation === refreshGeneration) {
        loadingMore.value = false
      }
    }
  }

  function decrementPendingCount(resolvedCount: number): void {
    const localPending = items.value.filter((item) => item.status === 'pending').length
    if (serverPendingCount.value === null) {
      serverPendingCount.value = localPending
      return
    }
    serverPendingCount.value = Math.max(localPending, serverPendingCount.value - resolvedCount)
  }

  async function answerQuestion(
    request: OrchestrationAnswerInboxQuestionRequest
  ): Promise<OrchestrationAnswerInboxQuestionResult> {
    const existing = items.value.find((entry) => entry.id === request.inboxItemId)
    if (existing?.kind === 'permission_approval') {
      throw new Error('HUMAN_APPROVAL_REQUIRED')
    }
    const wasPending = existing?.status === 'pending'
    const countSeqBefore = authoritativeCountSeq
    let shouldReconcileAfterFailure = false
    setSubmitting(request.inboxItemId, true)
    try {
      const result = await getSdk().answerInboxQuestion(request)
      deferredSnapshotWhileSubmitting.delete(request.inboxItemId)
      if (!disposed && result.item) {
        upsertItem(result.item)
        if (
          wasPending &&
          result.item.status !== 'pending' &&
          authoritativeCountSeq === countSeqBefore
        ) {
          decrementPendingCount(1)
        }
      }
      return result
    } catch (err) {
      if (deferredSnapshotWhileSubmitting.delete(request.inboxItemId)) {
        shouldReconcileAfterFailure = true
      }
      throw err
    } finally {
      setSubmitting(request.inboxItemId, false)
      if (shouldReconcileAfterFailure && !disposed && isEnabled.value) {
        void refresh(lastRequestFilter)
      }
    }
  }

  async function withdrawQuestion(
    request: OrchestrationWithdrawInboxQuestionRequest
  ): Promise<OrchestrationWithdrawInboxQuestionResult> {
    const existing = items.value.find((entry) => entry.id === request.inboxItemId)
    if (existing?.kind === 'permission_approval') {
      throw new Error('HUMAN_APPROVAL_REQUIRED')
    }
    const wasPending = existing?.status === 'pending'
    const countSeqBefore = authoritativeCountSeq
    let shouldReconcileAfterFailure = false
    setSubmitting(request.inboxItemId, true)
    try {
      const result = await getSdk().withdrawInboxQuestion(request)
      deferredSnapshotWhileSubmitting.delete(request.inboxItemId)
      if (!disposed && result.item) {
        upsertItem(result.item)
        if (
          wasPending &&
          result.item.status !== 'pending' &&
          authoritativeCountSeq === countSeqBefore
        ) {
          decrementPendingCount(1)
        }
      }
      return result
    } catch (err) {
      if (deferredSnapshotWhileSubmitting.delete(request.inboxItemId)) {
        shouldReconcileAfterFailure = true
      }
      throw err
    } finally {
      setSubmitting(request.inboxItemId, false)
      if (shouldReconcileAfterFailure && !disposed && isEnabled.value) {
        void refresh(lastRequestFilter)
      }
    }
  }

  async function resolvePermissionApproval(
    request: OrchestrationResolvePermissionApprovalRequest
  ): Promise<OrchestrationResolvePermissionApprovalResult> {
    const existing = items.value.find((entry) => entry.id === request.inboxItemId)
    const wasPending = existing?.status === 'pending'
    const countSeqBefore = authoritativeCountSeq
    const sdk = getSdk()
    if (typeof sdk.resolvePermissionApproval !== 'function') {
      throw new Error('PERMISSION_APPROVAL_CHANNEL_UNAVAILABLE')
    }
    setSubmitting(request.inboxItemId, true)
    try {
      const result = await sdk.resolvePermissionApproval(request)
      if (!disposed && result.item) {
        upsertItem(result.item)
        if (
          wasPending &&
          result.item.status !== 'pending' &&
          authoritativeCountSeq === countSeqBefore
        ) {
          decrementPendingCount(1)
        }
      }
      return result
    } finally {
      setSubmitting(request.inboxItemId, false)
    }
  }

  async function extendBudget(
    request: OrchestrationExtendBudgetRequest
  ): Promise<OrchestrationExtendBudgetResult> {
    const trackingId = request.inboxItemId ?? request.runGroupId
    const wasPending = request.inboxItemId
      ? items.value.some((item) => item.id === request.inboxItemId && item.status === 'pending')
      : false
    const countSeqBefore = authoritativeCountSeq
    setSubmitting(trackingId, true)
    try {
      const result = await getSdk().extendBudget(request)
      if (!disposed && request.inboxItemId) {
        const now = Date.now()
        items.value = sortInboxItems(
          items.value.map((item) =>
            item.id === request.inboxItemId
              ? { ...item, status: 'answered', resolvedAt: now }
              : item
          )
        )
        if (wasPending && authoritativeCountSeq === countSeqBefore) {
          decrementPendingCount(1)
        }
      }
      return result
    } finally {
      setSubmitting(trackingId, false)
    }
  }

  async function cancelTask(
    request: OrchestrationCancelTaskRequest
  ): Promise<OrchestrationCancelTaskResult> {
    const countSeqBefore = authoritativeCountSeq
    setSubmitting(request.taskId, true)
    try {
      const result = await getSdk().cancelTask(request)
      if (!disposed && result.cancelledTaskIds.length > 0) {
        const cancelled = new Set(result.cancelledTaskIds)
        const now = Date.now()
        let transitioned = 0
        items.value = sortInboxItems(
          items.value.map((item) => {
            if (item.taskId && cancelled.has(item.taskId) && item.status === 'pending') {
              transitioned += 1
              return { ...item, status: 'withdrawn', resolvedAt: now }
            }
            return item
          })
        )
        if (transitioned > 0 && authoritativeCountSeq === countSeqBefore) {
          decrementPendingCount(transitioned)
        }
      }
      return result
    } finally {
      setSubmitting(request.taskId, false)
    }
  }

  function resetState(): void {
    refreshGeneration += 1
    pushSeq += 1
    authoritativeCountSeq += 1
    pushedAtSeqById.clear()
    deferredSnapshotWhileSubmitting.clear()
    items.value = []
    serverPendingCount.value = null
    totalCount.value = 0
    hasMore.value = false
    loadingMore.value = false
    nextOffset.value = null
    nextCursor.value = null
    loading.value = false
    refreshing.value = false
    error.value = null
    hasLoadedOnce.value = false
    submittingIds.value = new Set()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    refreshGeneration += 1
    unsubscribePush()
  }

  watch(
    isEnabled,
    (active) => {
      if (disposed) return
      if (!active) {
        unsubscribePush()
        resetState()
        return
      }
      subscribePush()
      if (autoLoad) {
        void refresh()
      }
    },
    { immediate: true }
  )

  watch(
    () => toValue(options.sessionId),
    () => {
      if (disposed || !isEnabled.value || !autoLoad) return
      void refresh()
    }
  )

  if (getCurrentScope()) {
    onScopeDispose(dispose)
  }

  return {
    items: computed(() => items.value),
    permissionApprovals,
    humanQuestions,
    budgetEscalations,
    pendingCount,
    hasMore: computed(() => hasMore.value),
    loadingMore: computed(() => loadingMore.value),
    totalCount: computed(() => totalCount.value),
    loading: computed(() => loading.value),
    refreshing: computed(() => refreshing.value),
    showSkeleton: computed(() => showSkeleton.value),
    error: computed(() => error.value),
    submittingIds: computed(() => submittingIds.value),
    refresh,
    loadMore,
    answerQuestion,
    withdrawQuestion,
    resolvePermissionApproval,
    extendBudget,
    cancelTask,
    dispose
  }
}
