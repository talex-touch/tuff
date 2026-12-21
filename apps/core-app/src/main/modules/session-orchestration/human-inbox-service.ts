import {
  SessionOrchestrationErrorCode,
  type OrchestrationAnswerInboxQuestionRequest,
  type OrchestrationAnswerInboxQuestionResult,
  type OrchestrationInboxAnswer,
  type OrchestrationInboxBudgetPayload,
  type OrchestrationInboxItem,
  type OrchestrationInboxPermissionPayload,
  type OrchestrationInboxQuestionPayload,
  type OrchestrationInboxUpdatedPayload,
  type OrchestrationListInboxRequest,
  type OrchestrationListInboxResult,
  type OrchestrationPendingRequestInput,
  type OrchestrationPendingRequestResult,
  type OrchestrationResolvePermissionApprovalRequest,
  type OrchestrationResolvePermissionApprovalResult,
  type OrchestrationWithdrawInboxQuestionRequest,
  type OrchestrationWithdrawInboxQuestionResult,
  type OrchestrationWorkerAskRequest,
  type OrchestrationWorkerAskResult
} from '@talex-touch/utils/types/session-orchestration'
import {
  ToolConfirmationUnavailableError,
  type ConfirmationDecision
} from '../tool-gateway/gateway-server'
import {
  redactOrchestrationText,
  redactOrchestrationValue,
  SessionOrchestrationError,
  type OrchestrationCallerContext
} from './errors'
import type { SessionOrchestrationStore } from './session-orchestration-store'

export interface HumanInboxHooks {
  /** Called whenever an inbox item is created or settled so Host UI receives live push updates. */
  onInboxUpdated?: (event: OrchestrationInboxUpdatedPayload) => void
  /**
   * Called when a blocking question, surface-unavailable permission approval, or budget escalation
   * parks a task in `waiting_human` (decoupled from running stale timeout).
   */
  onTaskWaitingHuman?: (taskId: string, item: OrchestrationInboxItem) => Promise<void> | void
  /** Called when a worker asks its parent (`target: 'parent'`) so DAG engine wakes the parent. */
  onParentQuestionAsked?: (item: OrchestrationInboxItem) => Promise<void> | void
  /** Called after a pending `human_question` is answered; returns resumed task id if applicable. */
  onQuestionAnswered?: (
    item: OrchestrationInboxItem
  ) => Promise<string | null | void> | string | null | void
  /** Called after a `human_question` is withdrawn. */
  onQuestionWithdrawn?: (item: OrchestrationInboxItem) => Promise<void> | void
  /** Resolves the authoritative parent session ID for an inbox item (used to authorize parent answers). */
  resolveParentSessionId?: (item: OrchestrationInboxItem) => Promise<string | null>
  /** Notifies budget guard when a real human interacts with the inbox. */
  onHumanAnswered?: (item: OrchestrationInboxItem) => Promise<void> | void
  /**
   * Passthrough to the live `ToolGatewayModule` confirmation promise when a local human
   * approves or rejects a mirrored `permission_approval` directly inside Human Inbox.
   */
  resolveLivePermissionConfirmation?: (
    confirmationId: string,
    decision: ConfirmationDecision
  ) => boolean | Promise<boolean>
}

export interface HumanInboxServiceOptions {
  store: SessionOrchestrationStore
  getSecrets?: () => readonly string[]
  hooks?: HumanInboxHooks
}

export interface PermissionConfirmationSurfaceRequest {
  sessionId: string
  taskId?: string | null
  payload: OrchestrationInboxPermissionPayload
  confirmSurface?: (
    payload: OrchestrationInboxPermissionPayload,
    signal: AbortSignal
  ) => Promise<ConfirmationDecision>
  signal?: AbortSignal
}

export interface PermissionConfirmationSurfaceResult {
  status: 'approved' | 'denied' | 'waiting_human_surface_unavailable'
  inboxItem: OrchestrationInboxItem
  remember?: boolean
}

function isQuestionPayload(payload: unknown): payload is OrchestrationInboxQuestionPayload {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as OrchestrationInboxQuestionPayload).question === 'string'
  )
}

/**
 * Determines whether an inbox item actually blocks its task in `waiting_human`.
 * Non-blocking questions (`human_question` with `blocking === false`) neither park nor release
 * a task; blocking questions, permission approvals, and budget escalations do.
 */
export function isBlockingInboxItem(item: OrchestrationInboxItem): boolean {
  if (item.kind !== 'human_question') return true
  if (isQuestionPayload(item.payload)) {
    return item.payload.blocking !== false
  }
  return true
}

/**
 * Human Inbox service strictly separating:
 * - `permission_approval` (host human ONLY — zero agent/MCP approval capability),
 * - `human_question` (`target: 'human'` human-only; `target: 'parent'` authorized parent or human),
 * - `budget_escalation` (host human ONLY via `extendBudget`).
 *
 * Enforces `session-orchestration-contracts.md` §7:
 * - Any non-human/agent caller attempting to approve/resolve a `permission_approval` fails closed
 *   with `HUMAN_APPROVAL_REQUIRED`.
 * - Blocking questions and unavailable confirmation surfaces transition tasks into `waiting_human`
 *   (explicitly decoupled from running stale timeouts).
 * - All persisted payloads are scrubbed via `StreamSecretRedactor`.
 */
export class HumanInboxService {
  private readonly store: SessionOrchestrationStore
  private getSecrets: () => readonly string[]
  private hooks: HumanInboxHooks

  constructor(options: HumanInboxServiceOptions) {
    this.store = options.store
    this.getSecrets = options.getSecrets ?? (() => [])
    this.hooks = options.hooks ?? {}
  }

  setHooks(hooks: HumanInboxHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  setSecretProvider(provider: () => readonly string[]): void {
    this.getSecrets = provider
  }

  private async emitUpdated(
    item: OrchestrationInboxItem,
    reason: OrchestrationInboxUpdatedPayload['reason']
  ): Promise<void> {
    if (!this.hooks.onInboxUpdated) return
    try {
      const pendingCount = await this.store.countPendingInboxItems()
      this.hooks.onInboxUpdated({ item, pendingCount, reason })
    } catch {
      // Broadcast failures must not corrupt inbox state.
    }
  }

  async getInboxItem(id: string): Promise<OrchestrationInboxItem | null> {
    return await this.store.getInboxItem(id)
  }

  async listInbox(filter?: OrchestrationListInboxRequest): Promise<OrchestrationListInboxResult> {
    return await this.store.listInboxItems(filter)
  }

  async isTaskWaitingHuman(taskId: string, excludeInboxItemId?: string): Promise<boolean> {
    const result = await this.store.listInboxItems({ taskId, status: 'pending', unbounded: true })
    return result.items.some((item) => item.id !== excludeInboxItemId && isBlockingInboxItem(item))
  }

  /**
   * Creates a pending `permission_approval` entry (originating from host tool-gateway confirmation).
   */
  async createPermissionApproval(input: {
    sessionId: string
    taskId?: string | null
    payload: OrchestrationInboxPermissionPayload
  }): Promise<OrchestrationInboxItem> {
    const sessionId = input.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'sessionId is required for permission approval'
      )
    }

    const { value: redactedPayload } = redactOrchestrationValue(input.payload, this.getSecrets())
    const item = await this.store.createInboxItem({
      sessionId,
      taskId: input.taskId ?? null,
      kind: 'permission_approval',
      payload: redactedPayload
    })

    await this.emitUpdated(item, 'created')
    return item
  }

  /**
   * Executes a host permission confirmation with fail-closed surface-unavailable handling.
   *
   * If no host confirmation surface is mounted (`confirmSurface` missing or throws
   * `ToolConfirmationUnavailableError`), the inbox item remains `pending`, the associated task
   * transitions into `waiting_human` (decoupled from running timeout), and this method NEVER
   * silently approves and NEVER lies that the user denied.
   */
  async requestPermissionApprovalWithSurface(
    request: PermissionConfirmationSurfaceRequest
  ): Promise<PermissionConfirmationSurfaceResult> {
    const item = await this.createPermissionApproval({
      sessionId: request.sessionId,
      taskId: request.taskId ?? null,
      payload: request.payload
    })

    const controller = new AbortController()
    const signal = request.signal ?? controller.signal

    if (!request.confirmSurface) {
      if (item.taskId && this.hooks.onTaskWaitingHuman) {
        await this.hooks.onTaskWaitingHuman(item.taskId, item)
      }
      return {
        status: 'waiting_human_surface_unavailable',
        inboxItem: item
      }
    }

    try {
      const decision = await request.confirmSurface(
        item.payload as OrchestrationInboxPermissionPayload,
        signal
      )
      const resolved = await this.store.resolveInboxItem(item.id, 'answered', {
        approved: decision.approved === true,
        answeredBy: 'human'
      })
      const finalItem = resolved.item ?? item
      if (resolved.updated) {
        await this.hooks.onHumanAnswered?.(finalItem)
        await this.emitUpdated(finalItem, 'answered')
      }
      return {
        status: decision.approved === true ? 'approved' : 'denied',
        inboxItem: finalItem,
        remember: decision.remember === true
      }
    } catch (error) {
      if (error instanceof ToolConfirmationUnavailableError) {
        if (item.taskId && this.hooks.onTaskWaitingHuman) {
          await this.hooks.onTaskWaitingHuman(item.taskId, item)
        }
        return {
          status: 'waiting_human_surface_unavailable',
          inboxItem: item
        }
      }
      throw error
    }
  }

  /**
   * Resolves a pending `permission_approval` item.
   * Strictly rejects ANY non-human caller (session / agent / MCP / system) with `HUMAN_APPROVAL_REQUIRED`.
   */
  async resolvePermissionApproval(
    caller: OrchestrationCallerContext,
    inboxItemId: string,
    approved: boolean
  ): Promise<OrchestrationInboxItem> {
    if (caller.kind !== 'human') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Permission approvals require direct human confirmation via CoreApp Host UI'
      )
    }

    const existing = await this.store.getInboxItem(inboxItemId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemNotFound,
        `Inbox item '${inboxItemId}' not found`
      )
    }
    if (existing.kind !== 'permission_approval') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Inbox item '${inboxItemId}' is of kind '${existing.kind}', not 'permission_approval'`
      )
    }
    if (existing.status !== 'pending') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Permission approval '${inboxItemId}' is already '${existing.status}'`,
        { status: existing.status }
      )
    }

    const resolved = await this.store.resolveInboxItem(inboxItemId, 'answered', {
      approved: approved === true,
      answeredBy: 'human'
    })
    if (!resolved.updated || !resolved.item) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Permission approval '${inboxItemId}' was already resolved`
      )
    }

    await this.hooks.onHumanAnswered?.(resolved.item)
    await this.emitUpdated(resolved.item, 'answered')
    return resolved.item
  }

  /**
   * Host-only Human Inbox passthrough that drives the live `ToolGatewayModule` confirmation gate
   * directly. Fails closed (`expired_no_live_request`, marks item `expired`) if the live gateway
   * confirmation already timed out, was interrupted across restart, or had no live confirmationId.
   */
  async resolvePermissionApprovalFromHost(
    caller: OrchestrationCallerContext,
    request: OrchestrationResolvePermissionApprovalRequest
  ): Promise<OrchestrationResolvePermissionApprovalResult> {
    if (caller.kind !== 'human') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Permission approvals require direct human confirmation via CoreApp Host UI'
      )
    }

    const inboxItemId = request.inboxItemId?.trim()
    if (!inboxItemId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'inboxItemId is required'
      )
    }

    const existing = await this.store.getInboxItem(inboxItemId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemNotFound,
        `Inbox item '${inboxItemId}' not found`
      )
    }
    if (existing.kind !== 'permission_approval') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Inbox item '${inboxItemId}' is of kind '${existing.kind}', not 'permission_approval'`
      )
    }
    if (existing.status !== 'pending') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Permission approval '${inboxItemId}' is already '${existing.status}'`,
        { status: existing.status }
      )
    }

    const payload = existing.payload as OrchestrationInboxPermissionPayload
    const confirmationId =
      typeof payload.confirmationId === 'string' && payload.confirmationId.trim()
        ? payload.confirmationId.trim()
        : null

    if (confirmationId && this.hooks.resolveLivePermissionConfirmation) {
      const settledLive = await this.hooks.resolveLivePermissionConfirmation(confirmationId, {
        approved: request.approved === true,
        remember: request.remember === true
      })
      if (settledLive) {
        const current = await this.store.getInboxItem(inboxItemId)
        if (current && current.status === 'pending') {
          const fallbackResolved = await this.store.resolveInboxItem(inboxItemId, 'answered', {
            approved: request.approved === true,
            answeredBy: 'human'
          })
          if (fallbackResolved.updated && fallbackResolved.item) {
            await this.hooks.onHumanAnswered?.(fallbackResolved.item)
            await this.emitUpdated(fallbackResolved.item, 'answered')
            return {
              item: fallbackResolved.item,
              liveConfirmationSettled: true,
              status: 'settled_live'
            }
          }
        }
        const finalItem = (await this.store.getInboxItem(inboxItemId)) ?? existing
        return {
          item: finalItem,
          liveConfirmationSettled: true,
          status: 'settled_live'
        }
      }
    }

    const expired = await this.syncMirroredPermissionSettlement(inboxItemId, 'expired')
    const latest = expired ?? (await this.store.getInboxItem(inboxItemId)) ?? existing
    if (latest.status === 'answered') {
      return {
        item: latest,
        liveConfirmationSettled: true,
        status: 'settled_live'
      }
    }
    return {
      item: latest,
      liveConfirmationSettled: false,
      status: 'expired_no_live_request'
    }
  }

  /**
   * Synchronizes host-side ToolGateway settlement (timeout or cancellation) onto a mirrored
   * `permission_approval` inbox entry without granting approval.
   */
  async syncMirroredPermissionSettlement(
    inboxItemId: string,
    status: 'withdrawn' | 'expired'
  ): Promise<OrchestrationInboxItem | null> {
    const existing = await this.store.getInboxItem(inboxItemId)
    if (!existing || existing.kind !== 'permission_approval' || existing.status !== 'pending') {
      return null
    }
    const resolved = await this.store.resolveInboxItem(inboxItemId, status, null)
    if (!resolved.updated || !resolved.item) {
      return null
    }
    await this.emitUpdated(resolved.item, status === 'expired' ? 'expired' : 'withdrawn')
    return resolved.item
  }

  /**
   * Creates a `budget_escalation` inbox item when loop budgets or ping-pong breaker trips.
   */
  async createBudgetEscalation(input: {
    sessionId: string
    taskId?: string | null
    payload: OrchestrationInboxBudgetPayload
  }): Promise<OrchestrationInboxItem> {
    const { value: redactedPayload } = redactOrchestrationValue(input.payload, this.getSecrets())
    const item = await this.store.createInboxItem({
      sessionId: input.sessionId,
      taskId: input.taskId ?? null,
      kind: 'budget_escalation',
      payload: redactedPayload
    })

    if (item.taskId && this.hooks.onTaskWaitingHuman) {
      await this.hooks.onTaskWaitingHuman(item.taskId, item)
    }

    await this.emitUpdated(item, 'created')
    return item
  }

  /**
   * Resolves a pending `budget_escalation` item after human invokes `extendBudget`.
   */
  async resolveBudgetEscalation(
    caller: OrchestrationCallerContext,
    inboxItemId: string,
    additionalAutoTurns?: number
  ): Promise<OrchestrationInboxItem> {
    if (caller.kind !== 'human') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Budget escalations can only be resolved by a local human via Host UI'
      )
    }

    const existing = await this.store.getInboxItem(inboxItemId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemNotFound,
        `Inbox item '${inboxItemId}' not found`
      )
    }
    if (existing.kind !== 'budget_escalation') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Inbox item '${inboxItemId}' is of kind '${existing.kind}', not 'budget_escalation'`
      )
    }
    if (existing.status !== 'pending') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Budget escalation '${inboxItemId}' is already '${existing.status}'`,
        { status: existing.status }
      )
    }

    const resolved = await this.store.resolveInboxItem(inboxItemId, 'answered', {
      approved: true,
      ...(typeof additionalAutoTurns === 'number' ? { additionalAutoTurns } : {}),
      answeredBy: 'human'
    })
    if (!resolved.updated || !resolved.item) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Budget escalation '${inboxItemId}' was already resolved`
      )
    }

    await this.hooks.onHumanAnswered?.(resolved.item)
    await this.emitUpdated(resolved.item, 'answered')
    return resolved.item
  }

  /**
   * Worker/session blocking question (`tuff_worker_ask`).
   * Transitions the linked task to `waiting_human` (decoupled from running timeout) when `blocking`
   * is true, and wakes the parent coordinator when `target === 'parent'`.
   */
  async askQuestion(
    caller: OrchestrationCallerContext,
    request: OrchestrationWorkerAskRequest & { sessionId?: string; taskId?: string | null }
  ): Promise<OrchestrationWorkerAskResult> {
    // Never trust a forged sessionId when called by a managed session token.
    const sessionId =
      caller.kind === 'session'
        ? caller.sessionId?.trim()
        : (request.sessionId ?? caller.sessionId)?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.UnauthorizedCaller,
        'Caller sessionId is required to ask a question'
      )
    }

    const question = typeof request.question === 'string' ? request.question.trim() : ''
    if (!question) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Question text must be non-empty'
      )
    }

    if (request.target !== 'human' && request.target !== 'parent') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Invalid question target '${String(request.target)}'; expected 'human' or 'parent'`
      )
    }

    const blocking = request.blocking !== false
    const options = Array.isArray(request.options)
      ? request.options
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined

    const rawPayload: OrchestrationInboxQuestionPayload = {
      question,
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof request.multiple === 'boolean' ? { multiple: request.multiple } : {}),
      target: request.target,
      blocking
    }
    const { value: redactedPayload } = redactOrchestrationValue(rawPayload, this.getSecrets())

    let taskId = request.taskId ?? null
    if (!taskId) {
      const activeTasks = await this.store.listTasks({
        childSessionId: sessionId,
        statuses: ['dispatched', 'waiting_human'],
        limit: 1
      })
      taskId = activeTasks[0]?.id ?? null
    }

    const inboxItem = await this.store.createInboxItem({
      sessionId,
      taskId,
      kind: 'human_question',
      payload: redactedPayload
    })

    if (blocking && taskId && this.hooks.onTaskWaitingHuman) {
      await this.hooks.onTaskWaitingHuman(taskId, inboxItem)
    }

    if (request.target === 'parent' && this.hooks.onParentQuestionAsked) {
      await this.hooks.onParentQuestionAsked(inboxItem)
    }

    await this.emitUpdated(inboxItem, 'created')
    return { inboxItem }
  }

  /**
   * Answers a pending `human_question` item and resumes the waiting task.
   *
   * Strictly enforces:
   * - `permission_approval` items are NEVER answerable here and reject non-human callers with
   *   `HUMAN_APPROVAL_REQUIRED`.
   * - `budget_escalation` items require `extendBudget` by a human (`HUMAN_APPROVAL_REQUIRED`).
   * - `human_question` with `target: 'human'` rejects non-human callers with `HUMAN_APPROVAL_REQUIRED`.
   * - `human_question` with `target: 'parent'` allows the authorized parent session or a human.
   * - Already answered/withdrawn/expired items fail closed with `INBOX_ITEM_RESOLVED`.
   */
  async answerInboxQuestion(
    caller: OrchestrationCallerContext,
    request: OrchestrationAnswerInboxQuestionRequest
  ): Promise<OrchestrationAnswerInboxQuestionResult> {
    const inboxItemId = request.inboxItemId?.trim()
    if (!inboxItemId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'inboxItemId is required'
      )
    }

    const existing = await this.store.getInboxItem(inboxItemId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemNotFound,
        `Inbox item '${inboxItemId}' not found`
      )
    }

    if (existing.kind === 'permission_approval') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        caller.kind !== 'human'
          ? 'Agents cannot approve or answer permission_approval items; human confirmation in Host UI is required'
          : 'Permission approvals must be resolved via the dedicated confirmation channel, not answerInboxQuestion'
      )
    }

    if (existing.kind === 'budget_escalation') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Budget escalations require explicit human approval via extendBudget'
      )
    }

    const payload = isQuestionPayload(existing.payload) ? existing.payload : null
    if (!payload) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Inbox item '${inboxItemId}' has malformed question payload`
      )
    }

    if (payload.target === 'human' && caller.kind !== 'human') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Questions targeted at human can only be answered by a local human via Host UI'
      )
    }

    if (payload.target === 'parent' && caller.kind !== 'human') {
      const authorizedParent = await this.resolveAuthorizedParentSessionId(existing)
      if (
        caller.kind !== 'session' ||
        !caller.sessionId ||
        !authorizedParent ||
        caller.sessionId !== authorizedParent
      ) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.UnauthorizedCaller,
          `Caller '${caller.sessionId ?? caller.kind}' is not the authorized parent session for question '${inboxItemId}'`
        )
      }
    }

    if (existing.status !== 'pending') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Inbox question '${inboxItemId}' is already '${existing.status}'`,
        { status: existing.status }
      )
    }

    const selectedOptions = Array.isArray(request.selectedOptions)
      ? request.selectedOptions
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined
    const text = typeof request.text === 'string' ? request.text.trim() : undefined

    if ((!selectedOptions || selectedOptions.length === 0) && !text) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'An answer must provide selectedOptions and/or non-empty text'
      )
    }

    if (
      selectedOptions &&
      selectedOptions.length > 0 &&
      payload.options &&
      payload.options.length > 0
    ) {
      if (!payload.multiple && selectedOptions.length > 1) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Question allows selecting only one option'
        )
      }
      const allowed = new Set(payload.options)
      for (const option of selectedOptions) {
        if (!allowed.has(option)) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.InvalidInput,
            `Option '${option}' is not in the allowed choices`
          )
        }
      }
    }

    const rawAnswer: OrchestrationInboxAnswer = {
      ...(selectedOptions && selectedOptions.length > 0 ? { selectedOptions } : {}),
      ...(text ? { text } : {}),
      answeredBy: caller.kind === 'human' ? 'human' : 'parent'
    }
    const { value: redactedAnswer } = redactOrchestrationValue(rawAnswer, this.getSecrets())

    const resolved = await this.store.resolveInboxItem(inboxItemId, 'answered', redactedAnswer)
    if (!resolved.updated || !resolved.item) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Inbox question '${inboxItemId}' was already '${resolved.item?.status ?? 'resolved'}'`,
        { status: resolved.item?.status }
      )
    }

    let resumedTaskId: string | null = null
    if (this.hooks.onQuestionAnswered) {
      try {
        const resumed = await this.hooks.onQuestionAnswered(resolved.item)
        resumedTaskId = typeof resumed === 'string' ? resumed : null
      } catch (error) {
        // Keep the inbox question recoverable ONLY if the task is still waiting_human (or
        // taskless). If an intervening cancellation already terminated the task, do not reopen.
        const currentTask = resolved.item.taskId
          ? await this.store.getTask(resolved.item.taskId).catch(() => null)
          : null
        if (!resolved.item.taskId || currentTask?.status === 'waiting_human') {
          await this.store.reopenInboxItem(inboxItemId).catch(() => undefined)
        }
        throw error
      }
    }

    if (caller.kind === 'human') {
      await this.hooks.onHumanAnswered?.(resolved.item)
    }

    await this.emitUpdated(resolved.item, 'answered')
    return {
      item: resolved.item,
      resumedTaskId
    }
  }

  /**
   * Withdraws a pending `human_question` so stale cards cannot be answered later.
   */
  async withdrawInboxQuestion(
    caller: OrchestrationCallerContext,
    request: OrchestrationWithdrawInboxQuestionRequest
  ): Promise<OrchestrationWithdrawInboxQuestionResult> {
    const inboxItemId = request.inboxItemId?.trim()
    if (!inboxItemId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'inboxItemId is required'
      )
    }

    const existing = await this.store.getInboxItem(inboxItemId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemNotFound,
        `Inbox item '${inboxItemId}' not found`
      )
    }

    if (existing.kind === 'permission_approval') {
      if (caller.kind !== 'human') {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.HumanApprovalRequired,
          'Only a local human can cancel or decide permission_approval items'
        )
      }
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Permission approvals cannot be withdrawn via withdrawInboxQuestion'
      )
    }

    if (existing.kind !== 'human_question') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Inbox item '${inboxItemId}' is of kind '${existing.kind}', not 'human_question'`
      )
    }

    if (caller.kind === 'session') {
      const isOwner = caller.sessionId === existing.sessionId
      const parentId = isOwner ? null : await this.resolveAuthorizedParentSessionId(existing)
      const isParent = Boolean(parentId && caller.sessionId === parentId)
      if (!isOwner && !isParent) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.UnauthorizedCaller,
          `Session '${caller.sessionId ?? ''}' cannot withdraw question '${inboxItemId}'`
        )
      }
    }

    if (existing.status !== 'pending') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Inbox question '${inboxItemId}' is already '${existing.status}'`,
        { status: existing.status }
      )
    }

    const reasonText =
      typeof request.reason === 'string' && request.reason.trim()
        ? request.reason.trim()
        : undefined
    const answer: OrchestrationInboxAnswer | null = reasonText
      ? redactOrchestrationValue(
          {
            text: reasonText,
            answeredBy: caller.kind === 'human' ? 'human' : 'parent'
          } satisfies OrchestrationInboxAnswer,
          this.getSecrets()
        ).value
      : null

    const resolved = await this.store.resolveInboxItem(inboxItemId, 'withdrawn', answer)
    if (!resolved.updated || !resolved.item) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemResolved,
        `Inbox question '${inboxItemId}' was already '${resolved.item?.status ?? 'resolved'}'`,
        { status: resolved.item?.status }
      )
    }

    if (this.hooks.onQuestionWithdrawn) {
      try {
        await this.hooks.onQuestionWithdrawn(resolved.item)
      } catch (error) {
        // Keep the question recoverable ONLY if the task is still waiting_human (or taskless).
        const currentTask = resolved.item.taskId
          ? await this.store.getTask(resolved.item.taskId).catch(() => null)
          : null
        if (!resolved.item.taskId || currentTask?.status === 'waiting_human') {
          await this.store.reopenInboxItem(inboxItemId).catch(() => undefined)
        }
        throw error
      }
    }
    await this.emitUpdated(resolved.item, 'withdrawn')
    return { item: resolved.item }
  }

  /**
   * Withdraws pending inbox items attached to a cancelled/failed task (internal control-plane cleanup).
   * - Redacts `reason` through `StreamSecretRedactor` before persisting on `human_question` items.
   * - Preserves strict human-only semantics by writing `null` answer (never `answeredBy: 'parent'`)
   *   when withdrawing `permission_approval` or `budget_escalation` items.
   */
  async withdrawPendingForTask(taskId: string, reason?: string): Promise<number> {
    const pending = await this.store.listInboxItems({ taskId, status: 'pending', limit: 200 })
    const redactedReason =
      typeof reason === 'string' && reason.trim()
        ? redactOrchestrationText(reason.trim(), this.getSecrets()).text
        : null
    let count = 0
    for (const item of pending.items) {
      const answer: OrchestrationInboxAnswer | null =
        item.kind === 'human_question' && redactedReason
          ? { text: redactedReason, answeredBy: 'parent' }
          : null
      const resolved = await this.store.resolveInboxItem(item.id, 'withdrawn', answer)
      if (resolved.updated && resolved.item) {
        count += 1
        await this.emitUpdated(resolved.item, 'withdrawn')
      }
    }
    return count
  }

  /**
   * L023: Unified `tuff_pending_request` (`list` | `read` | `respond`) strictly scoped to
   * `kind === 'human_question'`.
   *
   * Security invariant:
   * - `permission_approval` and `budget_escalation` items are PHYSICALLY excluded from `list`
   *   and fail closed with `HUMAN_APPROVAL_REQUIRED` on `read` / `respond`.
   * - `human_question` with `target: 'human'` rejects non-human `respond` with `HUMAN_APPROVAL_REQUIRED`.
   * - `human_question` with `target: 'parent'` authorizes only the child's parent or a human.
   */
  async handlePendingRequest(
    caller: OrchestrationCallerContext,
    request: OrchestrationPendingRequestInput
  ): Promise<OrchestrationPendingRequestResult> {
    if (request.action === 'list') {
      const listed = await this.store.listInboxItems({
        kind: 'human_question',
        status: 'pending',
        ...(request.sessionId?.trim() ? { sessionId: request.sessionId.trim() } : {}),
        limit: 100
      })

      // Defense-in-depth physical filter: never return non-question items even if store changes.
      const questionsOnly = listed.items.filter((item) => item.kind === 'human_question')
      if (caller.kind === 'human') {
        return { action: 'list', items: questionsOnly }
      }

      const callerSessionId = caller.sessionId?.trim()
      if (!callerSessionId) {
        return { action: 'list', items: [] }
      }

      const visible: OrchestrationInboxItem[] = []
      for (const item of questionsOnly) {
        if (item.sessionId === callerSessionId) {
          visible.push(item)
          continue
        }
        const payload = isQuestionPayload(item.payload) ? item.payload : null
        if (payload?.target === 'parent') {
          const authorizedParent = await this.resolveAuthorizedParentSessionId(item)
          if (authorizedParent === callerSessionId) {
            visible.push(item)
          }
        }
      }
      return { action: 'list', items: visible }
    }

    const requestId = request.requestId?.trim()
    if (!requestId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `requestId is required for pending_request action '${request.action}'`
      )
    }

    const existing = await this.store.getInboxItem(requestId)
    if (!existing) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InboxItemNotFound,
        `Pending request '${requestId}' not found`
      )
    }

    if (existing.kind !== 'human_question') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        `Inbox item '${requestId}' (${existing.kind}) is strictly human-only and cannot be read or decided via pending_request`
      )
    }

    if (request.action === 'read') {
      if (caller.kind === 'session') {
        const callerSessionId = caller.sessionId?.trim()
        const isOwner = Boolean(callerSessionId && callerSessionId === existing.sessionId)
        const authorizedParent = isOwner
          ? null
          : await this.resolveAuthorizedParentSessionId(existing)
        const isParent = Boolean(callerSessionId && authorizedParent === callerSessionId)
        if (!isOwner && !isParent) {
          throw new SessionOrchestrationError(
            SessionOrchestrationErrorCode.UnauthorizedCaller,
            `Caller '${callerSessionId ?? ''}' is not authorized to inspect question '${requestId}'`
          )
        }
      }
      return { action: 'read', item: existing }
    }

    if (request.action === 'respond') {
      const answered = await this.answerInboxQuestion(caller, {
        inboxItemId: requestId,
        ...(request.answers?.selectedOptions
          ? { selectedOptions: request.answers.selectedOptions }
          : {}),
        ...(request.answers?.text ? { text: request.answers.text } : {})
      })
      return {
        action: 'respond',
        item: answered.item,
        resumedTaskId: answered.resumedTaskId ?? null
      }
    }

    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Unsupported pending_request action '${String(request.action)}'`
    )
  }

  private async resolveAuthorizedParentSessionId(
    item: OrchestrationInboxItem
  ): Promise<string | null> {
    if (this.hooks.resolveParentSessionId) {
      const resolved = await this.hooks.resolveParentSessionId(item)
      if (resolved) return resolved
    }
    if (item.taskId) {
      const task = await this.store.getTask(item.taskId)
      if (task) return task.awaitsParentSessionId ?? task.parentSessionId
    }
    const session = await this.store.getSessionRecord(item.sessionId)
    return session?.parentSessionId ?? null
  }
}
