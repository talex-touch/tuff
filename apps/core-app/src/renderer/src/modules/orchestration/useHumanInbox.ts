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
  loading: Readonly<Ref<boolean>>
  refreshing: Readonly<Ref<boolean>>
  showSkeleton: Readonly<Ref<boolean>>
  error: Readonly<Ref<string | null>>
  submittingIds: Readonly<Ref<ReadonlySet<string>>>
  refresh: (override?: OrchestrationListInboxRequest) => Promise<void>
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
    return b.createdAt - a.createdAt
  })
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

  let resolvedSdk: SessionOrchestrationSdk | null = options.sdk ?? null
  function getSdk(): SessionOrchestrationSdk {
    if (!resolvedSdk) {
      resolvedSdk = useSessionOrchestrationSdk()
    }
    return resolvedSdk
  }

  const items = ref<OrchestrationInboxItem[]>([])
  const serverPendingCount = ref<number | null>(null)
  const loading = ref(false)
  const refreshing = ref(false)
  const error = ref<string | null>(null)
  const hasLoadedOnce = ref(false)
  const submittingIds = ref<Set<string>>(new Set())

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

  let refreshGeneration = 0
  let authoritativeCountSeq = 0
  let disposed = false
  let disposePush: (() => void) | null = null

  function setSubmitting(id: string, active: boolean): void {
    const next = new Set(submittingIds.value)
    if (active) next.add(id)
    else next.delete(id)
    submittingIds.value = next
  }

  function upsertItem(next: OrchestrationInboxItem): void {
    const sessionFilter = toValue(options.sessionId)
    if (sessionFilter && next.sessionId !== sessionFilter) return
    const index = items.value.findIndex((entry) => entry.id === next.id)
    if (index >= 0) {
      const copy = [...items.value]
      copy.splice(index, 1, next)
      items.value = sortInboxItems(copy)
    } else {
      items.value = sortInboxItems([next, ...items.value])
    }
  }

  function applyInboxPush(payload: OrchestrationInboxUpdatedPayload): void {
    if (disposed || !isEnabled.value) return
    const sessionFilter = toValue(options.sessionId)
    if (payload.item?.id) {
      upsertItem(payload.item)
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
    const isInitial = !hasLoadedOnce.value
    if (isInitial) {
      loading.value = true
    } else {
      refreshing.value = true
    }
    error.value = null

    try {
      const sessionId = toValue(options.sessionId) ?? undefined
      const request: OrchestrationListInboxRequest = {
        ...(sessionId ? { sessionId } : {}),
        ...(override ?? {})
      }
      const result = await getSdk().listInbox(request)
      if (disposed || generation !== refreshGeneration || !isEnabled.value) return
      items.value = sortInboxItems(result.items ?? [])
      serverPendingCount.value = sessionId
        ? null
        : typeof result.pendingCount === 'number' && Number.isFinite(result.pendingCount)
          ? Math.max(0, Math.floor(result.pendingCount))
          : items.value.filter((item) => item.status === 'pending').length
      if (!sessionId) {
        authoritativeCountSeq += 1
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
    setSubmitting(request.inboxItemId, true)
    try {
      const result = await getSdk().answerInboxQuestion(request)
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

  async function withdrawQuestion(
    request: OrchestrationWithdrawInboxQuestionRequest
  ): Promise<OrchestrationWithdrawInboxQuestionResult> {
    const existing = items.value.find((entry) => entry.id === request.inboxItemId)
    if (existing?.kind === 'permission_approval') {
      throw new Error('HUMAN_APPROVAL_REQUIRED')
    }
    const wasPending = existing?.status === 'pending'
    const countSeqBefore = authoritativeCountSeq
    setSubmitting(request.inboxItemId, true)
    try {
      const result = await getSdk().withdrawInboxQuestion(request)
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
        if (transitioned > 0) {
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
    items.value = []
    serverPendingCount.value = null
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
    loading: computed(() => loading.value),
    refreshing: computed(() => refreshing.value),
    showSkeleton: computed(() => showSkeleton.value),
    error: computed(() => error.value),
    submittingIds: computed(() => submittingIds.value),
    refresh,
    answerQuestion,
    withdrawQuestion,
    resolvePermissionApproval,
    extendBudget,
    cancelTask,
    dispose
  }
}
