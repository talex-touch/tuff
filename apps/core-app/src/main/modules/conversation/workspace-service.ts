import type {
  ConversationWorkspaceSettings,
  ConversationWorkspaceState,
  ConversationWorkspaceStatus,
  WorkspaceExecutionProjection,
  WorkspaceExternalCliState,
  WorkspaceForkRequest,
  WorkspaceHostMessage,
  WorkspaceQueuedInput,
  WorkspaceSubmitRequest,
  WorkspaceSubmitResult,
  WorkspaceAttachmentRef,
  WorkspaceUpdateQueuedRequest
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { IntelligenceMessageAttachment } from '@talex-touch/utils/types/intelligence'
import type { MainDatabase } from '../../db/db-write'
import type { StoredConversationMessage } from './conversation-store'
import type { QueueStore } from '@talex-touch/pi-desktop-reuse/ports'
import type { StoredWorkspaceAttachment } from './workspace-attachments'
import { createHash, randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { TurnQueue } from '@talex-touch/pi-desktop-reuse/turn-queue'
import { cloneMessagesForFork } from '@talex-touch/pi-desktop-reuse/session-fork'
import { scheduleDbWrite } from '../../db/db-write'
import {
  conversationAttachments,
  conversationFileReviews,
  conversationMessageAttachments,
  conversationMessages,
  conversationQueuedInputs,
  conversationSyncState,
  conversationWorkspaces,
  conversationWorkspaceReceipts,
  conversations,
  localAiCliSessions
} from '../../db/schema'
import { databaseModule } from '../database'
import { aiOrchestratorStore } from '../ai/ai-orchestrator-store'
import { cliProviderIdForKind, resolveCliProfileKind } from '../ai/cli-runtime'
import { isContextInputProviderSafe } from '../ai/intelligence-context-hygiene'
import { getProject } from '../project/project-store'
import { getLocalAiCliSessionForConversation } from '../local-ai-cli/session-store'
import {
  peekConversationWorkspaceRoot,
  resolveConversationWorkspaceRoot
} from '../local-ai-cli/workspace-root'
import type { PreparedPiNativeFork } from '../local-ai-cli/pi-native-fork'
import { preparePiNativeFork } from '../local-ai-cli/pi-native-fork'
import { emitConversationMutation, getConversation } from './conversation-store'
import { fileReviewService } from './file-review-service'
import { WorkspaceAttachmentStore } from './workspace-attachments'

const MAX_PENDING = 8
const idSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !value.includes('\0'))
const externalCliPermissionModeSchema = z.enum(['read-only', 'review', 'workspace-write', 'full'])
const externalCliClaudePermissionModeSchema = z.enum([
  'plan',
  'manual',
  'acceptEdits',
  'dontAsk',
  'auto'
])
const externalCliWorktreeSchema = z.union([
  z.boolean(),
  z
    .object({
      enabled: z.boolean().optional(),
      baseRef: z.string().min(1).max(256).optional(),
      branchPrefix: z.string().min(1).max(128).optional(),
      detached: z.boolean().optional(),
      cleanupOnComplete: z.boolean().optional(),
      forceCleanup: z.boolean().optional()
    })
    .strict()
])
const externalCliSettingsSchema = z
  .object({
    bridgeTuffMcp: z.boolean().optional(),
    permissionMode: externalCliPermissionModeSchema.optional(),
    claudePermissionMode: externalCliClaudePermissionModeSchema.optional(),
    worktree: externalCliWorktreeSchema.optional()
  })
  .strict()
const settingsSchema = z
  .object({
    mode: z.enum(['chat', 'agent']),
    profileId: z.string().min(1).max(256).optional(),
    providerId: z.string().min(1).max(256).optional(),
    model: z.string().min(1).max(512).optional(),
    reasoningEffort: z.enum(['auto', 'low', 'medium', 'high', 'max']).optional(),
    autoContext: z.boolean().optional(),
    bridgeTuffMcp: z.boolean().optional(),
    permissionMode: externalCliPermissionModeSchema.optional(),
    claudePermissionMode: externalCliClaudePermissionModeSchema.optional(),
    worktree: externalCliWorktreeSchema.optional(),
    externalCli: externalCliSettingsSchema.optional()
  })
  .strict()
const refSchema = z
  .object({
    id: idSchema,
    kind: z.enum(['image', 'audio']),
    name: z.string().max(256).optional(),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'audio/wav']),
    // The audio cap is 10MB of PCM plus the WAV header (`workspace-attachments.ts`).
    size: z
      .number()
      .int()
      .positive()
      .max(10 * 1024 * 1024 + 44)
  })
  .strict()
const inputSchema = z
  .object({
    id: idSchema,
    conversationId: idSchema,
    text: z
      .string()
      .min(1)
      .max(4 * 1024 * 1024),
    settings: settingsSchema,
    projectId: idSchema.nullable(),
    createdAt: z.number().int().nonnegative(),
    attachments: z.array(refSchema).max(16).optional(),
    deliveryMode: z.enum(['steer', 'queue']).optional(),
    lead: z
      .object({ text: z.string().max(64 * 1024), note: z.string().max(128 * 1024) })
      .strict()
      .optional(),
    retryOfMessageId: idSchema.optional(),
    answersToolCallId: idSchema.optional(),
    /** Main-only durable queue markers (never accepted on renderer `submitSchema` and stripped on read). */
    orchestrated: z.boolean().optional(),
    internalUserMeta: z.record(z.string(), z.unknown()).optional()
  })
  .strict()
const submitSchema = z
  .object({
    conversationId: idSchema,
    id: idSchema,
    text: z
      .string()
      .trim()
      .min(1)
      .max(4 * 1024 * 1024),
    settings: settingsSchema.optional(),
    attachments: z
      .array(
        z
          .object({
            type: z.literal('image'),
            dataUrl: z.string().max(15 * 1024 * 1024),
            name: z.string().max(256).optional()
          })
          .strict()
      )
      .max(16)
      .optional(),
    create: z
      .object({ projectId: idSchema.nullable(), title: z.string().max(512) })
      .strict()
      .optional(),
    lead: z
      .object({ text: z.string().max(64 * 1024), note: z.string().max(128 * 1024) })
      .strict()
      .optional(),
    retryOfMessageId: idSchema.optional(),
    answersToolCallId: idSchema.optional(),
    deliveryMode: z.enum(['steer', 'queue']).optional(),
    voiceRecordingId: z.string().uuid().optional()
  })
  .strict()

export const MAX_WORKSPACE_TURN_RECOVERY_ATTEMPTS = 1

export interface WorkspaceTurnRecoveryContext {
  attempt: number
  priorContent: string
  priorParts?: unknown[]
}

export interface WorkspaceAdmittedTurn {
  input: WorkspaceQueuedInput
  user: StoredConversationMessage
  assistant: StoredConversationMessage
  context?: ConversationWorkspaceState['context']
  recovery?: WorkspaceTurnRecoveryContext
  orchestrated?: boolean
}
export type WorkspaceDirectAdmission =
  | { disposition: 'duplicate'; state: ConversationWorkspaceState }
  | { disposition: 'started'; turn: WorkspaceAdmittedTurn; state: ConversationWorkspaceState }

export interface WorkspaceInitializeOptions {
  autoResumeOnStartup?: boolean
}

/** Main-only metadata attached to an admitted user message (never exposed on renderer IPC). */
export interface WorkspaceInternalAdmissionOptions {
  userMeta?: Record<string, unknown>
  orchestrated?: boolean
}

export interface WorkspaceServiceOptions {
  getDb?: () => MainDatabase
  attachments?: WorkspaceAttachmentStore
  validateSettings?: (settings: ConversationWorkspaceSettings) => Promise<void>
  onChanged?: (state: ConversationWorkspaceState) => void
  /** Whether cold initialization preserves eligible active turns & queues for startup auto-resume. */
  autoResumeOnStartup?: boolean | (() => boolean)
  /** The file behind a kept voice clip's id, or `null` once it is gone (voice module). */
  resolveVoiceRecording?: (recordingId: string) => string | null
  /** The clip has been copied into the conversation; its kept original can go. */
  releaseVoiceRecording?: (recordingId: string) => Promise<void> | void
  /** Optional projection of live/persisted external CLI session state for agent workspaces. */
  readExternalCliState?: (
    conversationId: string,
    profileId?: string
  ) => WorkspaceExternalCliState | null | Promise<WorkspaceExternalCliState | null>
}

interface PendingAdmission {
  create?: { title: string; projectId: string | null }
  attachments: StoredWorkspaceAttachment[]
}

interface PendingClaim {
  input: WorkspaceQueuedInput
  user: StoredConversationMessage
  assistant: StoredConversationMessage
}

const MAIN_ONLY_USER_META_KEYS = new Set([
  'orchestrationDispatchKind',
  'executorProfileId',
  'runGroupId',
  'taskId'
])

function stripMainOnlyMessageMeta(
  meta: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!meta) return undefined
  let stripped = false
  const next: Record<string, unknown> = {}
  for (const [entryKey, value] of Object.entries(meta)) {
    if (MAIN_ONLY_USER_META_KEYS.has(entryKey)) {
      stripped = true
      continue
    }
    next[entryKey] = value
  }
  if (!stripped) return meta
  return Object.keys(next).length > 0 ? next : undefined
}

const DEFAULT_SETTINGS: ConversationWorkspaceSettings = {
  mode: 'chat',
  reasoningEffort: 'auto',
  autoContext: true
}

/** Main SQLite authority; all mutation paths share this conversation's serial admission lane. */
export class ConversationWorkspaceService {
  private initializing: Promise<void> | undefined
  private initialized = false
  private readonly locks = new Map<string, Promise<void>>()
  private readonly queues = new Map<string, TurnQueue>()
  private readonly admissions = new Map<string, PendingAdmission>()
  private readonly claims = new Map<string, PendingClaim>()
  private readonly internalUserMeta = new Map<string, Record<string, unknown>>()
  private readonly recoverableActiveTurns = new Map<string, string>()
  private readonly recoverableQueueConversations = new Set<string>()
  private readonly startupInterruptedConversations = new Set<string>()
  private readonly attachments: WorkspaceAttachmentStore
  private readonly db: () => MainDatabase

  constructor(private readonly options: WorkspaceServiceOptions = {}) {
    this.db = options.getDb ?? (() => databaseModule.getDb())
    this.attachments = options.attachments ?? new WorkspaceAttachmentStore()
  }

  async initialize(options?: WorkspaceInitializeOptions): Promise<void> {
    if (this.initialized) return
    if (this.initializing) return this.initializing
    this.initializing = (async () => {
      const autoResume =
        options?.autoResumeOnStartup ??
        resolveAutoResumeOption(this.options.autoResumeOnStartup, false)
      const preservedActive = new Map<string, string>()
      const preservedQueues = new Set<string>()
      const interruptedOnInit = new Set<string>()
      const db = this.db()
      await scheduleDbWrite('conversation.workspace.restore', async () => {
        await db.transaction(async (tx) => {
          const workspaces = await tx.select().from(conversationWorkspaces)
          for (const workspace of workspaces) {
            const active = workspace.activeTurnId
            const queuedRows = await tx
              .select({
                id: conversationQueuedInputs.id,
                inputJson: conversationQueuedInputs.inputJson
              })
              .from(conversationQueuedInputs)
              .where(eq(conversationQueuedInputs.conversationId, workspace.conversationId))
            const orphanedOrchestratedIds: string[] = []
            let remainingPending = 0
            for (const qRow of queuedRows) {
              const parsedInput = safeJsonParse(qRow.inputJson)
              const isOrchestratedQueued =
                parsedInput &&
                typeof parsedInput === 'object' &&
                ((parsedInput as { orchestrated?: unknown }).orchestrated === true ||
                  Boolean(
                    (
                      parsedInput as {
                        internalUserMeta?: { orchestrationDispatchKind?: unknown }
                      }
                    ).internalUserMeta?.orchestrationDispatchKind
                  ))
              if (isOrchestratedQueued) {
                orphanedOrchestratedIds.push(qRow.id)
              } else {
                remainingPending += 1
              }
            }
            if (orphanedOrchestratedIds.length > 0) {
              const cleanupNow = Date.now()
              await tx
                .delete(conversationQueuedInputs)
                .where(
                  and(
                    eq(conversationQueuedInputs.conversationId, workspace.conversationId),
                    inArray(conversationQueuedInputs.id, orphanedOrchestratedIds)
                  )
                )
              await tx
                .update(conversationWorkspaceReceipts)
                .set({ status: 'interrupted', updatedAt: cleanupNow })
                .where(
                  and(
                    eq(conversationWorkspaceReceipts.conversationId, workspace.conversationId),
                    inArray(conversationWorkspaceReceipts.id, orphanedOrchestratedIds),
                    eq(conversationWorkspaceReceipts.status, 'queued')
                  )
                )
            }
            const pending = remainingPending > 0 ? { id: queuedRows[0]?.id } : undefined
            if (!active && !pending) continue
            const now = Date.now()
            if (!autoResume) {
              if (active) {
                await interruptActiveTurnInTx(
                  tx,
                  workspace.conversationId,
                  active,
                  now,
                  'interrupted',
                  'WORKSPACE_TURN_INTERRUPTED'
                )
                interruptedOnInit.add(workspace.conversationId)
              } else {
                await tx
                  .update(conversationWorkspaces)
                  .set({
                    queueHeld: true,
                    revision: workspace.revision + 1,
                    updatedAt: now
                  })
                  .where(eq(conversationWorkspaces.conversationId, workspace.conversationId))
              }
              continue
            }

            if (active) {
              const rows = await tx
                .select()
                .from(conversationMessages)
                .where(eq(conversationMessages.conversationId, workspace.conversationId))
                .orderBy(asc(conversationMessages.seq))
              const mapped: StoredConversationMessage[] = rows.map((row) => ({
                id: row.id,
                role: row.role as StoredConversationMessage['role'],
                content: row.content,
                status: row.status as StoredConversationMessage['status'],
                meta: parseMetaSafe(row.meta),
                seq: row.seq,
                createdAt: row.createdAt
              }))
              const pair = findActiveAssistantAndUser(mapped, active)
              const parsedSettings = settingsSchema.safeParse(safeJsonParse(workspace.settingsJson))
              const attempts = pair ? readRecoveryAttempts(pair.assistant.meta) : Infinity
              const isOrchestratedTurn = Boolean(pair?.user.meta?.orchestrationDispatchKind)
              const eligible =
                !isOrchestratedTurn &&
                workspace.status === 'running' &&
                workspace.queueHeld === false &&
                pair !== null &&
                pair.user.content.trim().length > 0 &&
                parsedSettings.success &&
                attempts < MAX_WORKSPACE_TURN_RECOVERY_ATTEMPTS

              if (eligible) {
                await tx
                  .update(conversationWorkspaces)
                  .set({
                    runId: null,
                    pendingRunJson: null,
                    revision: workspace.revision + 1,
                    updatedAt: now
                  })
                  .where(eq(conversationWorkspaces.conversationId, workspace.conversationId))
                preservedActive.set(workspace.conversationId, active)
              } else {
                await interruptActiveTurnInTx(
                  tx,
                  workspace.conversationId,
                  active,
                  now,
                  'interrupted',
                  'WORKSPACE_TURN_INTERRUPTED'
                )
                interruptedOnInit.add(workspace.conversationId)
              }
            } else if (pending) {
              if (workspace.queueHeld === false && workspace.status === 'idle') {
                preservedQueues.add(workspace.conversationId)
              } else if (!workspace.queueHeld) {
                await tx
                  .update(conversationWorkspaces)
                  .set({
                    queueHeld: true,
                    revision: workspace.revision + 1,
                    updatedAt: now
                  })
                  .where(eq(conversationWorkspaces.conversationId, workspace.conversationId))
              }
            }
          }
        })
      })
      for (const [conversationId, turnId] of preservedActive) {
        this.recoverableActiveTurns.set(conversationId, turnId)
      }
      for (const conversationId of preservedQueues) {
        this.recoverableQueueConversations.add(conversationId)
      }
      for (const conversationId of interruptedOnInit) {
        this.startupInterruptedConversations.add(conversationId)
      }
      this.initialized = true
    })().finally(() => {
      this.initializing = undefined
    })
    return this.initializing
  }

  async listRecoverableConversations(): Promise<{
    activeConversationIds: string[]
    queuedConversationIds: string[]
  }> {
    await this.initialize()
    return {
      activeConversationIds: [...this.recoverableActiveTurns.keys()],
      queuedConversationIds: [...this.recoverableQueueConversations]
    }
  }

  listStartupInterruptedConversations(): string[] {
    return [...this.startupInterruptedConversations]
  }

  async finalizeDisabledRecovery(): Promise<string[]> {
    await this.initialize()
    const interrupted = new Set<string>(this.startupInterruptedConversations)
    const activeEntries = [...this.recoverableActiveTurns.entries()]
    const queuedIds = [...this.recoverableQueueConversations]

    for (const [conversationId, preservedTurnId] of activeEntries) {
      await this.serial(conversationId, async () => {
        this.recoverableActiveTurns.delete(conversationId)
        this.recoverableQueueConversations.delete(conversationId)
        const row = await this.workspaceRow(conversationId)
        if (!row || row.activeTurnId !== preservedTurnId) return
        this.queues.get(conversationId)?.hold(conversationId)
        const now = Date.now()
        await scheduleDbWrite('conversation.workspace.interrupt-recovery', () =>
          this.db().transaction(async (tx) => {
            const [current] = await tx
              .select()
              .from(conversationWorkspaces)
              .where(eq(conversationWorkspaces.conversationId, conversationId))
            if (!current || current.activeTurnId !== preservedTurnId) return
            await interruptActiveTurnInTx(
              tx,
              conversationId,
              preservedTurnId,
              now,
              'interrupted',
              'WORKSPACE_TURN_INTERRUPTED'
            )
          })
        )
        interrupted.add(conversationId)
        this.startupInterruptedConversations.add(conversationId)
        await this.changed(conversationId, true)
      })
    }

    for (const conversationId of queuedIds) {
      await this.serial(conversationId, async () => {
        this.recoverableQueueConversations.delete(conversationId)
        const row = await this.workspaceRow(conversationId)
        if (!row || row.activeTurnId || row.queueHeld) return
        const [pending] = await this.db()
          .select({ id: conversationQueuedInputs.id })
          .from(conversationQueuedInputs)
          .where(eq(conversationQueuedInputs.conversationId, conversationId))
          .limit(1)
        if (!pending) return
        this.queues.get(conversationId)?.hold(conversationId)
        await scheduleDbWrite('conversation.workspace.hold-recovery-queue', () =>
          this.db()
            .update(conversationWorkspaces)
            .set({
              queueHeld: true,
              revision: sql`${conversationWorkspaces.revision} + 1`,
              updatedAt: Date.now()
            })
            .where(eq(conversationWorkspaces.conversationId, conversationId))
        )
        await this.changed(conversationId)
      })
    }

    return [...interrupted]
  }

  async claimRecoverableTurn(
    conversationId: string,
    options?: { canCommit?: () => boolean }
  ): Promise<WorkspaceAdmittedTurn | undefined> {
    return this.serial(conversationId, async () => {
      if (options?.canCommit && !options.canCommit()) return undefined
      this.recoverableActiveTurns.delete(conversationId)
      const row = await this.workspaceRow(conversationId)
      const conversation = await getConversation(conversationId)
      if (!row || !conversation || !row.activeTurnId) return undefined
      if (row.status !== 'running' || row.queueHeld) return undefined
      const turnId = row.activeTurnId

      const interruptMalformed = async (): Promise<undefined> => {
        this.queues.get(conversationId)?.hold(conversationId)
        const now = Date.now()
        await scheduleDbWrite('conversation.workspace.interrupt-recovery', () =>
          this.db().transaction(async (tx) => {
            const [current] = await tx
              .select()
              .from(conversationWorkspaces)
              .where(eq(conversationWorkspaces.conversationId, conversationId))
            if (!current || current.activeTurnId !== turnId) return
            await interruptActiveTurnInTx(
              tx,
              conversationId,
              turnId,
              now,
              'interrupted',
              'WORKSPACE_TURN_INTERRUPTED'
            )
          })
        )
        this.startupInterruptedConversations.add(conversationId)
        await this.changed(conversationId, true)
        return undefined
      }

      const pair = findActiveAssistantAndUser(conversation.messages, turnId)
      if (!pair) return interruptMalformed()
      const priorAttempts = readRecoveryAttempts(pair.assistant.meta)
      if (priorAttempts >= MAX_WORKSPACE_TURN_RECOVERY_ATTEMPTS) return interruptMalformed()

      const assistantMeta =
        pair.assistant.meta && typeof pair.assistant.meta === 'object'
          ? (pair.assistant.meta as Record<string, unknown>)
          : {}
      const parsedSettings = settingsSchema.safeParse(
        assistantMeta.admittedSettings !== undefined
          ? assistantMeta.admittedSettings
          : safeJsonParse(row.settingsJson)
      )
      if (!parsedSettings.success) return interruptMalformed()

      const isRetryTurn =
        pair.user.id !== `user-${turnId}` || typeof assistantMeta.retryOfMessageId === 'string'
      let admittedText: string
      let retryOfMessageId: string | undefined
      if (isRetryTurn) {
        if (typeof assistantMeta.retryText !== 'string' || !assistantMeta.retryText.trim()) {
          // Legacy retry turn whose admitted retry text was not persisted: fail closed rather
          // than substituting the broader/older original user message objective.
          return interruptMalformed()
        }
        admittedText = assistantMeta.retryText
        if (typeof assistantMeta.retryOfMessageId === 'string') {
          retryOfMessageId = assistantMeta.retryOfMessageId
        }
      } else {
        admittedText = pair.user.content
      }

      const links = await this.db()
        .select()
        .from(conversationMessageAttachments)
        .where(
          and(
            eq(conversationMessageAttachments.conversationId, conversationId),
            eq(conversationMessageAttachments.messageId, pair.user.id)
          )
        )
      const attachmentIds = links.map((link) => link.attachmentId)
      const attachmentRows = attachmentIds.length
        ? await this.db()
            .select()
            .from(conversationAttachments)
            .where(
              and(
                eq(conversationAttachments.conversationId, conversationId),
                inArray(conversationAttachments.id, attachmentIds)
              )
            )
        : []
      const refs: WorkspaceAttachmentRef[] = attachmentRows.map((asset) => ({
        id: asset.id,
        kind: asset.mimeType === 'audio/wav' ? ('audio' as const) : ('image' as const),
        mimeType: asset.mimeType as WorkspaceAttachmentRef['mimeType'],
        size: asset.size,
        ...(asset.name ? { name: asset.name } : {})
      }))

      const parsedInput = inputSchema.safeParse({
        id: turnId,
        conversationId,
        text: admittedText,
        settings: parsedSettings.data,
        projectId: conversation.projectId,
        createdAt: pair.assistant.createdAt,
        ...(refs.length ? { attachments: refs } : {}),
        ...(retryOfMessageId ? { retryOfMessageId } : {})
      })
      if (!parsedInput.success) return interruptMalformed()
      const input: WorkspaceQueuedInput = parsedInput.data

      try {
        await this.validate(input.settings, input.projectId)
      } catch {
        return interruptMalformed()
      }

      if (options?.canCommit && !options.canCommit()) {
        this.recoverableActiveTurns.set(conversationId, turnId)
        return undefined
      }

      const now = Date.now()
      const nextAttempt = priorAttempts + 1
      const priorContent = pair.assistant.content
      const priorParts = Array.isArray(pair.assistant.meta?.parts)
        ? pair.assistant.meta.parts
        : undefined
      const nextMeta: Record<string, unknown> = {
        ...(pair.assistant.meta ?? {}),
        turnId,
        admittedSettings: input.settings,
        ...(retryOfMessageId ? { retryOfMessageId, retryText: admittedText } : {}),
        recoveryAttempts: nextAttempt,
        recoveredAt: now
      }

      let claimed = false
      await scheduleDbWrite('conversation.workspace.claim-recovery', () =>
        this.db().transaction(async (tx) => {
          if (options?.canCommit && !options.canCommit()) {
            return
          }
          const [current] = await tx
            .select()
            .from(conversationWorkspaces)
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          if (
            !current ||
            current.activeTurnId !== turnId ||
            current.status !== 'running' ||
            current.queueHeld
          ) {
            return
          }
          await tx
            .update(conversationMessages)
            .set({ meta: JSON.stringify(nextMeta) })
            .where(
              and(
                eq(conversationMessages.conversationId, conversationId),
                eq(conversationMessages.id, pair.assistant.id)
              )
            )
          await tx
            .update(conversationWorkspaces)
            .set({
              runId: null,
              pendingRunJson: null,
              revision: sql`${conversationWorkspaces.revision} + 1`,
              updatedAt: now
            })
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          claimed = true
        })
      )
      if (!claimed) {
        if (options?.canCommit && !options.canCommit()) {
          this.recoverableActiveTurns.set(conversationId, turnId)
        }
        return undefined
      }

      const updatedAssistant: StoredConversationMessage = {
        ...pair.assistant,
        meta: nextMeta
      }
      // State publication failure must never abandon an already-committed claim and strand
      // the turn as running without a runner slot.
      try {
        await this.changed(conversationId)
      } catch {
        // Runner still owns the committed turn and will emit subsequent snapshots/settlements.
      }
      return {
        input,
        user: pair.user,
        assistant: updatedAssistant,
        context: row.contextJson ? JSON.parse(row.contextJson) : undefined,
        recovery: {
          attempt: nextAttempt,
          priorContent,
          ...(priorParts ? { priorParts } : {})
        }
      }
    })
  }

  async releaseUnstartedRecoveryClaim(
    conversationId: string,
    turnId: string,
    priorAttempts: number
  ): Promise<void> {
    await this.serial(conversationId, async () => {
      const conversation = await getConversation(conversationId)
      const assistant = conversation?.messages.find(
        (message) => message.role === 'assistant' && message.id === `assistant-${turnId}`
      )
      if (!assistant) return
      const restoredMeta: Record<string, unknown> = { ...(assistant.meta ?? {}) }
      if (priorAttempts <= 0) {
        delete restoredMeta.recoveryAttempts
        delete restoredMeta.recoveredAt
      } else {
        restoredMeta.recoveryAttempts = priorAttempts
      }
      await scheduleDbWrite('conversation.workspace.release-unstarted-recovery', () =>
        this.db().transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(conversationWorkspaces)
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          if (!current || current.activeTurnId !== turnId || current.status !== 'running') return
          await tx
            .update(conversationMessages)
            .set({ meta: JSON.stringify(restoredMeta) })
            .where(
              and(
                eq(conversationMessages.conversationId, conversationId),
                eq(conversationMessages.id, assistant.id)
              )
            )
          await tx
            .update(conversationWorkspaces)
            .set({
              revision: sql`${conversationWorkspaces.revision} + 1`,
              updatedAt: Date.now()
            })
            .where(eq(conversationWorkspaces.conversationId, conversationId))
        })
      )
      this.recoverableActiveTurns.set(conversationId, turnId)
    })
  }

  async interruptClaimedTurn(conversationId: string, turnId: string): Promise<void> {
    await this.serial(conversationId, async () => {
      this.queues.get(conversationId)?.hold(conversationId)
      const now = Date.now()
      await scheduleDbWrite('conversation.workspace.interrupt-claimed', () =>
        this.db().transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(conversationWorkspaces)
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          if (!current || current.activeTurnId !== turnId) return
          await interruptActiveTurnInTx(
            tx,
            conversationId,
            turnId,
            now,
            'interrupted',
            'WORKSPACE_TURN_INTERRUPTED'
          )
        })
      )
      try {
        await this.changed(conversationId, true)
      } catch {
        // Best-effort state publication during failure reconciliation.
      }
    })
  }

  private async serial<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    await this.initialize()
    const previous = this.locks.get(conversationId) ?? Promise.resolve()
    let unlock!: () => void
    const held = new Promise<void>((resolve) => {
      unlock = resolve
    })
    const tail = previous.then(() => held)
    this.locks.set(conversationId, tail)
    await previous
    try {
      return await operation()
    } finally {
      unlock()
      if (this.locks.get(conversationId) === tail) this.locks.delete(conversationId)
    }
  }

  private async validate(
    settings: ConversationWorkspaceSettings,
    projectId: string | null
  ): Promise<void> {
    if (projectId !== null) {
      const project = await getProject(projectId)
      if (!project || project.archived) throw new Error('WORKSPACE_PROJECT_UNAVAILABLE')
      const root = await realpath(project.rootPath).catch(() => '')
      if (!root || root !== project.rootPath || !(await stat(root)).isDirectory())
        throw new Error('WORKSPACE_PROJECT_UNAVAILABLE')
    }
    if (settings.mode === 'agent') {
      if (!settings.profileId) throw new Error('WORKSPACE_PROFILE_UNAVAILABLE')
      const profile = await aiOrchestratorStore.getProfile(settings.profileId)
      if (!profile?.enabled) throw new Error('WORKSPACE_PROFILE_UNAVAILABLE')
    }
    await this.options.validateSettings?.(settings)
  }

  private async workspaceRow(conversationId: string) {
    const [row] = await this.db()
      .select()
      .from(conversationWorkspaces)
      .where(eq(conversationWorkspaces.conversationId, conversationId))
    return row
  }

  private async queue(conversationId: string): Promise<TurnQueue> {
    const existing = this.queues.get(conversationId)
    if (existing) return existing
    const store: QueueStore = {
      listAll: async () =>
        (
          await this.db()
            .select()
            .from(conversationQueuedInputs)
            .where(eq(conversationQueuedInputs.conversationId, conversationId))
            .orderBy(asc(conversationQueuedInputs.position))
        ).map((row) => ({
          id: row.id,
          sessionId: conversationId,
          content: inputSchema.parse(JSON.parse(row.inputJson)).text,
          inputHash: row.inputHash,
          createdAt: row.createdAt,
          ...(row.priority === null ? {} : { priority: row.priority }),
          payload: inputSchema.parse(JSON.parse(row.inputJson))
        })),
      push: async (record) => {
        const input = inputSchema.parse(record.payload)
        const admission = this.admissions.get(key(conversationId, record.id))
        if (!admission) throw new Error('WORKSPACE_STALE_TURN')
        const db = this.db()
        await scheduleDbWrite('conversation.workspace.enqueue', () =>
          db.transaction(async (tx) => {
            const [conversation] = await tx
              .select()
              .from(conversations)
              .where(eq(conversations.id, conversationId))
            if (!conversation) {
              if (!admission.create) throw new Error('WORKSPACE_NOT_FOUND')
              await tx.insert(conversations).values({
                id: conversationId,
                title: admission.create.title,
                projectId: admission.create.projectId,
                createdAt: Date.now(),
                updatedAt: Date.now()
              })
              await tx.insert(conversationWorkspaces).values({
                conversationId,
                settingsJson: JSON.stringify(input.settings),
                updatedAt: Date.now()
              })
            }
            const pending = await tx
              .select({ id: conversationQueuedInputs.id })
              .from(conversationQueuedInputs)
              .where(eq(conversationQueuedInputs.conversationId, conversationId))
            if (pending.length >= MAX_PENDING) throw new Error('WORKSPACE_QUEUE_FULL')
            const [position] = await tx
              .select({
                value: sql<number>`coalesce(max(${conversationQueuedInputs.position}), -1)`
              })
              .from(conversationQueuedInputs)
              .where(eq(conversationQueuedInputs.conversationId, conversationId))
            for (const attachment of admission.attachments)
              await tx.insert(conversationAttachments).values(attachment)
            await tx.insert(conversationQueuedInputs).values({
              id: input.id,
              conversationId,
              inputJson: JSON.stringify(input),
              inputHash: record.inputHash,
              position: Number(position?.value ?? -1) + 1,
              createdAt: input.createdAt
            })
            await tx.insert(conversationWorkspaceReceipts).values({
              conversationId,
              id: input.id,
              inputHash: record.inputHash,
              status: 'queued',
              createdAt: input.createdAt,
              updatedAt: input.createdAt
            })
            await tx
              .update(conversationWorkspaces)
              .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
              .where(eq(conversationWorkspaces.conversationId, conversationId))
            const [wsSyncRow] = await tx
              .select({
                sessionRole: conversationWorkspaces.sessionRole,
                parentSessionId: conversationWorkspaces.parentSessionId
              })
              .from(conversationWorkspaces)
              .where(eq(conversationWorkspaces.conversationId, conversationId))
              .limit(1)
            const isInternalQueuedUser =
              (input as { internalUserMeta?: Record<string, unknown> }).internalUserMeta
                ?.orchestrationInternal === true ||
              this.internalUserMeta.get(key(conversationId, input.id))?.orchestrationInternal ===
                true
            if (
              (conversation ? conversation.projectId : input.projectId) === null &&
              !isLocalOnlyOrchestrationWorkspace(wsSyncRow) &&
              !isInternalQueuedUser
            ) {
              await tx
                .insert(conversationSyncState)
                .values({ conversationId, dirtyAt: Date.now(), deletedAt: null })
                .onConflictDoUpdate({
                  target: conversationSyncState.conversationId,
                  set: { dirtyAt: Date.now(), deletedAt: null }
                })
            }
          })
        )
      },
      remove: async (id) => {
        const claim = this.claims.get(key(conversationId, id))
        const db = this.db()
        return scheduleDbWrite('conversation.workspace.dequeue', () =>
          db.transaction(async (tx) => {
            const [row] = await tx
              .select()
              .from(conversationQueuedInputs)
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  eq(conversationQueuedInputs.id, id)
                )
              )
            if (!row) return false
            let claimedWorkspaceLocalOnly = false
            if (claim) {
              const [workspace] = await tx
                .select()
                .from(conversationWorkspaces)
                .where(eq(conversationWorkspaces.conversationId, conversationId))
              if (!workspace || workspace.queueHeld || workspace.activeTurnId)
                throw new Error('WORKSPACE_BUSY')
              claimedWorkspaceLocalOnly = isLocalOnlyOrchestrationWorkspace(workspace)
              const messages = await tx
                .select()
                .from(conversationMessages)
                .where(eq(conversationMessages.conversationId, conversationId))
                .orderBy(asc(conversationMessages.seq))
              const nextSeq = (messages.at(-1)?.seq ?? -1) + 1
              if (claim.input.retryOfMessageId) {
                const last = messages.at(-1)
                if (
                  !last ||
                  last.id !== claim.input.retryOfMessageId ||
                  last.role !== 'assistant' ||
                  last.status !== 'failed'
                )
                  throw new Error('WORKSPACE_STALE_TURN')
                await tx
                  .delete(conversationMessages)
                  .where(
                    and(
                      eq(conversationMessages.conversationId, conversationId),
                      eq(conversationMessages.id, last.id)
                    )
                  )
                claim.assistant.seq = last.seq
                await tx
                  .insert(conversationMessages)
                  .values(messageRow(conversationId, claim.assistant))
              } else {
                let seq = nextSeq
                if (!messages.length && claim.input.lead) {
                  await tx.insert(conversationMessages).values({
                    conversationId,
                    id: `lead-${id}`,
                    role: 'assistant',
                    content: claim.input.lead.text,
                    status: 'complete',
                    meta: JSON.stringify({ leadNote: claim.input.lead.note }),
                    seq: seq++,
                    createdAt: Date.now()
                  })
                }
                claim.user.seq = seq++
                claim.assistant.seq = seq
                await tx
                  .insert(conversationMessages)
                  .values([
                    messageRow(conversationId, claim.user),
                    messageRow(conversationId, claim.assistant)
                  ])
                for (const attachment of claim.input.attachments ?? []) {
                  await tx.insert(conversationMessageAttachments).values({
                    conversationId,
                    messageId: claim.user.id,
                    attachmentId: attachment.id
                  })
                }
              }
              if (claim.input.answersToolCallId) {
                for (const message of messages) {
                  const meta = parseMeta(message.meta)
                  const parts = Array.isArray(meta?.parts) ? meta.parts : []
                  let changed = false
                  for (const part of parts)
                    if (
                      part &&
                      typeof part === 'object' &&
                      'type' in part &&
                      part.type === 'tool-call' &&
                      'id' in part &&
                      part.id === claim.input.answersToolCallId
                    ) {
                      Object.assign(part, { submitted: true })
                      changed = true
                    }
                  if (changed)
                    await tx
                      .update(conversationMessages)
                      .set({ meta: JSON.stringify(meta) })
                      .where(
                        and(
                          eq(conversationMessages.conversationId, conversationId),
                          eq(conversationMessages.id, message.id)
                        )
                      )
                }
              }
              await tx
                .update(conversationWorkspaces)
                .set({
                  status: 'running',
                  activeTurnId: id,
                  runId: null,
                  pendingRunJson: null,
                  settingsJson: JSON.stringify(claim.input.settings),
                  revision: sql`${conversationWorkspaces.revision} + 1`,
                  updatedAt: Date.now()
                })
                .where(eq(conversationWorkspaces.conversationId, conversationId))
            }
            if (
              claim &&
              claim.input.projectId === null &&
              !claimedWorkspaceLocalOnly &&
              claim.user.meta?.orchestrationInternal !== true
            )
              await tx
                .insert(conversationSyncState)
                .values({ conversationId, dirtyAt: Date.now(), deletedAt: null })
                .onConflictDoUpdate({
                  target: conversationSyncState.conversationId,
                  set: { dirtyAt: Date.now(), deletedAt: null }
                })
            await tx
              .delete(conversationQueuedInputs)
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  eq(conversationQueuedInputs.id, id)
                )
              )
            await tx
              .update(conversationWorkspaceReceipts)
              .set({ status: claim ? 'running' : 'removed', updatedAt: Date.now() })
              .where(
                and(
                  eq(conversationWorkspaceReceipts.conversationId, conversationId),
                  eq(conversationWorkspaceReceipts.id, id)
                )
              )
            await tx
              .update(conversations)
              .set({ updatedAt: Date.now() })
              .where(eq(conversations.id, conversationId))
            await tx
              .update(conversationWorkspaces)
              .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
              .where(eq(conversationWorkspaces.conversationId, conversationId))
            return true
          })
        ).then((removed) => {
          if (removed) {
            this.internalUserMeta.delete(key(conversationId, id))
          }
          return removed
        })
      },
      prioritize: async (id) => {
        const db = this.db()
        await scheduleDbWrite('conversation.workspace.promote', () =>
          db.transaction(async (tx) => {
            const [maximum] = await tx
              .select({
                value: sql<number>`coalesce(max(${conversationQueuedInputs.priority}), 0)`
              })
              .from(conversationQueuedInputs)
              .where(eq(conversationQueuedInputs.conversationId, conversationId))
            await tx
              .update(conversationQueuedInputs)
              .set({ priority: Number(maximum?.value ?? 0) + 1 })
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  eq(conversationQueuedInputs.id, id),
                  isNull(conversationQueuedInputs.priority)
                )
              )
            await tx
              .update(conversationWorkspaces)
              .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
              .where(eq(conversationWorkspaces.conversationId, conversationId))
          })
        )
      },
      reorder: async (id, direction) => {
        const db = this.db()
        return scheduleDbWrite('conversation.workspace.reorder', () =>
          db.transaction(async (tx) => {
            const rows = await tx
              .select()
              .from(conversationQueuedInputs)
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  isNull(conversationQueuedInputs.priority)
                )
              )
              .orderBy(asc(conversationQueuedInputs.position))
            const index = rows.findIndex((row) => row.id === id)
            const neighbour = rows[index + (direction === 'up' ? -1 : 1)]
            const current = rows[index]
            if (!current || !neighbour) return false
            await tx
              .update(conversationQueuedInputs)
              .set({ position: neighbour.position })
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  eq(conversationQueuedInputs.id, current.id)
                )
              )
            await tx
              .update(conversationQueuedInputs)
              .set({ position: current.position })
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  eq(conversationQueuedInputs.id, neighbour.id)
                )
              )
            await tx
              .update(conversationWorkspaces)
              .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
              .where(eq(conversationWorkspaces.conversationId, conversationId))
            return true
          })
        )
      },
      moveBefore: async (id, beforeId) => {
        const db = this.db()
        return scheduleDbWrite('conversation.workspace.move-before', () =>
          db.transaction(async (tx) => {
            const rows = await tx
              .select()
              .from(conversationQueuedInputs)
              .where(eq(conversationQueuedInputs.conversationId, conversationId))
              .orderBy(asc(conversationQueuedInputs.position))
            const fromIndex = rows.findIndex((row) => row.id === id)
            if (fromIndex === -1) return false
            if (beforeId !== null && beforeId !== id && !rows.some((row) => row.id === beforeId)) {
              return false
            }
            const reordered = [...rows]
            const [moved] = reordered.splice(fromIndex, 1)
            if (!moved) return false
            if (beforeId === null) {
              reordered.push(moved)
            } else if (beforeId === id) {
              reordered.splice(fromIndex, 0, moved)
            } else {
              const targetIdx = reordered.findIndex((row) => row.id === beforeId)
              if (targetIdx === -1) {
                reordered.push(moved)
              } else {
                reordered.splice(targetIdx, 0, moved)
              }
            }
            for (let idx = 0; idx < reordered.length; idx += 1) {
              const row = reordered[idx]!
              if (row.position !== idx) {
                await tx
                  .update(conversationQueuedInputs)
                  .set({ position: idx })
                  .where(
                    and(
                      eq(conversationQueuedInputs.conversationId, conversationId),
                      eq(conversationQueuedInputs.id, row.id)
                    )
                  )
              }
            }
            await tx
              .update(conversationWorkspaces)
              .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
              .where(eq(conversationWorkspaces.conversationId, conversationId))
            return true
          })
        )
      }
    }
    const queue = new TurnQueue(store, MAX_PENDING)
    await queue.restore()
    const workspace = await this.workspaceRow(conversationId)
    if (!workspace?.queueHeld) queue.resume(conversationId)
    this.queues.set(conversationId, queue)
    return queue
  }

  private async readState(conversationId: string): Promise<ConversationWorkspaceState | null> {
    const conversation = await getConversation(conversationId)
    if (!conversation) return null
    let row = await this.workspaceRow(conversationId)
    if (!row) {
      const last = [...conversation.messages]
        .reverse()
        .find((message) => message.role === 'assistant' && message.meta)
      const settings: ConversationWorkspaceSettings = {
        ...DEFAULT_SETTINGS,
        ...(typeof last?.meta?.provider === 'string' && typeof last.meta.model === 'string'
          ? { providerId: last.meta.provider, model: last.meta.model }
          : {})
      }
      await scheduleDbWrite('conversation.workspace.initialize-legacy', () =>
        this.db()
          .insert(conversationWorkspaces)
          .values({ conversationId, settingsJson: JSON.stringify(settings), updatedAt: Date.now() })
          .onConflictDoNothing()
      )
      row = await this.workspaceRow(conversationId)
    }
    if (!row) throw new Error('WORKSPACE_NOT_FOUND')
    const links = await this.db()
      .select()
      .from(conversationMessageAttachments)
      .where(eq(conversationMessageAttachments.conversationId, conversationId))
    const assets = await this.db()
      .select()
      .from(conversationAttachments)
      .where(eq(conversationAttachments.conversationId, conversationId))
    const publicAssets = new Map<string, WorkspaceAttachmentRef>()
    for (const asset of assets) publicAssets.set(asset.id, await this.attachments.publicRef(asset))
    const messages: WorkspaceHostMessage[] = conversation.messages.map((message) => {
      const { meta: rawMeta, ...restMessage } = message
      const publicMeta = stripMainOnlyMessageMeta(rawMeta)
      return {
        ...restMessage,
        ...(publicMeta ? { meta: publicMeta } : {}),
        ...(Array.isArray(rawMeta?.parts) ? { parts: rawMeta.parts } : {}),
        // As the runner sent it live (`wireMessage`): a reload that dropped the detail would leave a
        // failure main caught with no words but its code.
        ...(typeof rawMeta?.errorCode === 'string'
          ? {
              error: {
                code: rawMeta.errorCode,
                detail: typeof rawMeta.errorDetail === 'string' ? rawMeta.errorDetail : ''
              }
            }
          : {}),
        attachments: links
          .filter((link) => link.messageId === message.id)
          .flatMap((link) => publicAssets.get(link.attachmentId) ?? [])
      }
    })
    const queue = await this.queue(conversationId)
    const inputs = queue.list(conversationId).map((record) => {
      const {
        orchestrated: _orchestrated,
        internalUserMeta: _internalUserMeta,
        ...publicInput
      } = inputSchema.parse(record.payload)
      return {
        ...publicInput,
        ...(record.priority === undefined ? {} : { priority: 'promoted' as const }),
        attachments: publicInput.attachments?.map((ref) => publicAssets.get(ref.id) ?? ref)
      }
    })
    const workspaceRoot = conversation.projectId
      ? ((await getProject(conversation.projectId).catch(() => null))?.rootPath ?? undefined)
      : await peekConversationWorkspaceRoot(conversationId).catch(() => undefined)
    const settings = settingsSchema.parse(JSON.parse(row.settingsJson))
    const externalCli =
      settings.mode === 'agent' && this.options.readExternalCliState
        ? ((await this.options.readExternalCliState(conversationId, settings.profileId)) ??
          undefined)
        : undefined
    return {
      conversationId,
      projectId: conversation.projectId,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      settings,
      status: row.status as ConversationWorkspaceStatus,
      ...(row.activeTurnId ? { activeTurnId: row.activeTurnId } : {}),
      ...(row.runId ? { runId: row.runId } : {}),
      queueHeld: row.queueHeld,
      queue: inputs,
      messages,
      ...(row.contextJson ? { context: JSON.parse(row.contextJson) } : {}),
      ...(row.pendingRunJson ? { pendingRun: JSON.parse(row.pendingRunJson) } : {}),
      ...(externalCli ? { externalCli } : {}),
      revision: row.revision,
      updatedAt: row.updatedAt
    }
  }

  private async changed(
    conversationId: string,
    contentChanged = false
  ): Promise<ConversationWorkspaceState> {
    const state = await this.readState(conversationId)
    if (!state) throw new Error('WORKSPACE_NOT_FOUND')
    if (contentChanged)
      emitConversationMutation({
        type: 'upsert',
        conversationId,
        projectId: state.projectId,
        updatedAt: state.updatedAt,
        source: 'local'
      })
    this.options.onChanged?.(state)
    return state
  }

  async get(conversationId: string): Promise<ConversationWorkspaceState | null> {
    idSchema.parse(conversationId)
    return this.serial(conversationId, () => this.readState(conversationId))
  }

  async notifyExternalCliStateChanged(
    conversationId: string
  ): Promise<ConversationWorkspaceState | null> {
    idSchema.parse(conversationId)
    return this.serial(conversationId, async () => {
      const state = await this.readState(conversationId)
      if (!state) return null
      this.options.onChanged?.(state)
      return state
    })
  }

  async configure(
    conversationId: string,
    input: ConversationWorkspaceSettings
  ): Promise<ConversationWorkspaceState> {
    const settings = settingsSchema.parse(input)
    return this.serial(conversationId, async () => {
      const held = await this.readState(conversationId)
      if (!held) throw new Error('WORKSPACE_NOT_FOUND')
      if (settings.mode !== held.settings.mode && held.messages.length)
        throw new Error('WORKSPACE_MODE_REQUIRES_FORK')
      await this.validate(settings, held.projectId)
      await scheduleDbWrite('conversation.workspace.configure', () =>
        this.db()
          .update(conversationWorkspaces)
          .set({
            settingsJson: JSON.stringify(settings),
            revision: sql`${conversationWorkspaces.revision} + 1`,
            updatedAt: Date.now()
          })
          .where(eq(conversationWorkspaces.conversationId, conversationId))
      )
      return this.changed(conversationId)
    })
  }

  async enqueue(
    raw: WorkspaceSubmitRequest,
    internal?: WorkspaceInternalAdmissionOptions
  ): Promise<WorkspaceSubmitResult> {
    const request = submitSchema.parse(raw)
    if (
      !isContextInputProviderSafe(
        [request.text, request.lead?.text, request.lead?.note].filter(Boolean).join('\n')
      )
    )
      throw new Error('WORKSPACE_INPUT_INVALID')
    return this.serial(request.conversationId, async () => {
      const held = await this.readState(request.conversationId)
      if (!held && !request.create) throw new Error('WORKSPACE_NOT_FOUND')
      const projectId = held?.projectId ?? request.create?.projectId ?? null
      if (held && request.create && held.projectId !== request.create.projectId)
        throw new Error('WORKSPACE_PROJECT_UNAVAILABLE')
      const settings = request.settings ?? held?.settings ?? DEFAULT_SETTINGS
      if (held?.messages.length && settings.mode !== held.settings.mode)
        throw new Error('WORKSPACE_MODE_REQUIRES_FORK')
      await this.validate(settings, projectId)
      if (request.retryOfMessageId) {
        const last = held?.messages.at(-1)
        if (
          held?.activeTurnId ||
          !last ||
          last.id !== request.retryOfMessageId ||
          last.role !== 'assistant' ||
          last.status !== 'failed'
        )
          throw new Error('WORKSPACE_STALE_TURN')
      }
      const digest = createHash('sha256')
        .update(
          JSON.stringify({
            ...request,
            attachments: request.attachments?.map((attachment) => ({
              type: attachment.type,
              name: attachment.name,
              digest: createHash('sha256').update(attachment.dataUrl).digest('hex')
            }))
          })
        )
        .digest('hex')
      const [receipt] = await this.db()
        .select()
        .from(conversationWorkspaceReceipts)
        .where(
          and(
            eq(conversationWorkspaceReceipts.conversationId, request.conversationId),
            eq(conversationWorkspaceReceipts.id, request.id)
          )
        )
      if (receipt) {
        if (receipt.inputHash !== digest) throw new Error('WORKSPACE_STALE_TURN')
        if (receipt.status === 'interrupted' && internal?.orchestrated) {
          throw new Error('WORKSPACE_TURN_INTERRUPTED')
        }
        return { disposition: 'duplicate', state: (await this.readState(request.conversationId))! }
      }
      const queue = await this.queue(request.conversationId)
      if (queue.size(request.conversationId) >= MAX_PENDING) throw new Error('WORKSPACE_QUEUE_FULL')
      const stored = await this.attachments.persist(
        request.conversationId,
        request.attachments ?? []
      )
      if (request.voiceRecordingId) {
        // A voice message: the clip is copied here, the turn's text is its transcript.
        const source = this.options.resolveVoiceRecording?.(request.voiceRecordingId) ?? null
        try {
          if (!source) throw new Error('WORKSPACE_VOICE_UNAVAILABLE')
          stored.push(await this.attachments.persistAudio(request.conversationId, source))
        } catch (error) {
          await this.attachments.remove(stored)
          throw error
        }
      }
      let refs = stored.map((asset) => ({
        id: asset.id,
        kind: asset.mimeType === 'audio/wav' ? ('audio' as const) : ('image' as const),
        mimeType: asset.mimeType,
        size: asset.size,
        ...(asset.name ? { name: asset.name } : {})
      }))
      if (request.retryOfMessageId) {
        const previousUser = [...(held?.messages ?? [])]
          .reverse()
          .find((message) => message.role === 'user')
        refs = previousUser?.attachments?.map(({ previewUrl: _preview, ...ref }) => ref) ?? []
      }
      const input: WorkspaceQueuedInput & {
        orchestrated?: boolean
        internalUserMeta?: Record<string, unknown>
      } = {
        id: request.id,
        conversationId: request.conversationId,
        text: request.text,
        settings,
        projectId,
        createdAt: Date.now(),
        ...(request.deliveryMode ? { deliveryMode: request.deliveryMode } : {}),
        ...(refs.length ? { attachments: refs } : {}),
        ...(request.lead ? { lead: request.lead } : {}),
        ...(request.retryOfMessageId ? { retryOfMessageId: request.retryOfMessageId } : {}),
        ...(request.answersToolCallId ? { answersToolCallId: request.answersToolCallId } : {}),
        ...(internal?.orchestrated ? { orchestrated: true } : {}),
        ...(internal?.userMeta ? { internalUserMeta: { ...internal.userMeta } } : {})
      }
      this.admissions.set(key(request.conversationId, request.id), {
        create: held ? undefined : request.create,
        attachments: stored
      })
      if (internal?.userMeta) {
        this.internalUserMeta.set(key(request.conversationId, request.id), { ...internal.userMeta })
      }
      let pushed = false
      try {
        await queue.push({
          id: input.id,
          sessionId: request.conversationId,
          content: input.text,
          inputHash: digest,
          createdAt: input.createdAt,
          payload: input
        })
        pushed = true
        if (input.deliveryMode === 'steer') {
          await queue.promote(request.conversationId, input.id)
        }
      } catch (error) {
        let rolledBack = !pushed
        if (pushed) {
          rolledBack = await queue
            .remove(request.conversationId, input.id)
            .then(() => true)
            .catch(() => false)
        }
        if (rolledBack) {
          this.internalUserMeta.delete(key(request.conversationId, request.id))
          await this.attachments.remove(stored)
        }
        throw error
      } finally {
        this.admissions.delete(key(request.conversationId, request.id))
      }
      if (request.voiceRecordingId) {
        // The conversation holds its own copy now. A clip that fails to go is swept by the voice
        // module's retention, so this never fails the send.
        void Promise.resolve(this.options.releaseVoiceRecording?.(request.voiceRecordingId)).catch(
          () => undefined
        )
      }
      return { disposition: 'queued', state: await this.changed(request.conversationId, !held) }
    })
  }
  async canStartDirectly(conversationId: string): Promise<boolean> {
    return this.serial(conversationId, async () => {
      const state = await this.readState(conversationId)
      if (!state) return true
      if (
        state.activeTurnId ||
        state.queueHeld ||
        state.status === 'running' ||
        state.status === 'pending_approval'
      )
        return false
      const queue = await this.queue(conversationId)
      return queue.size(conversationId) === 0
    })
  }

  async admitDirectly(
    raw: WorkspaceSubmitRequest,
    internal?: WorkspaceInternalAdmissionOptions
  ): Promise<WorkspaceDirectAdmission> {
    const request = submitSchema.parse(raw)
    if (
      !isContextInputProviderSafe(
        [request.text, request.lead?.text, request.lead?.note].filter(Boolean).join('\n')
      )
    )
      throw new Error('WORKSPACE_INPUT_INVALID')
    return this.serial(request.conversationId, async () => {
      const held = await this.readState(request.conversationId)
      if (!held && !request.create) throw new Error('WORKSPACE_NOT_FOUND')
      const projectId = held?.projectId ?? request.create?.projectId ?? null
      if (held && request.create && held.projectId !== request.create.projectId)
        throw new Error('WORKSPACE_PROJECT_UNAVAILABLE')
      const settings = request.settings ?? held?.settings ?? DEFAULT_SETTINGS
      if (held?.messages.length && settings.mode !== held.settings.mode)
        throw new Error('WORKSPACE_MODE_REQUIRES_FORK')
      await this.validate(settings, projectId)
      if (request.retryOfMessageId) {
        const last = held?.messages.at(-1)
        if (
          held?.activeTurnId ||
          !last ||
          last.id !== request.retryOfMessageId ||
          last.role !== 'assistant' ||
          last.status !== 'failed'
        )
          throw new Error('WORKSPACE_STALE_TURN')
      }
      if (
        held &&
        (held.activeTurnId ||
          held.queueHeld ||
          held.status === 'running' ||
          held.status === 'pending_approval')
      )
        throw new Error('WORKSPACE_BUSY')
      const queue = await this.queue(request.conversationId)
      if (queue.size(request.conversationId) > 0) throw new Error('WORKSPACE_BUSY')

      const digest = createHash('sha256')
        .update(
          JSON.stringify({
            ...request,
            attachments: request.attachments?.map((attachment) => ({
              type: attachment.type,
              name: attachment.name,
              digest: createHash('sha256').update(attachment.dataUrl).digest('hex')
            }))
          })
        )
        .digest('hex')
      const [receipt] = await this.db()
        .select()
        .from(conversationWorkspaceReceipts)
        .where(
          and(
            eq(conversationWorkspaceReceipts.conversationId, request.conversationId),
            eq(conversationWorkspaceReceipts.id, request.id)
          )
        )
      if (receipt) {
        if (receipt.inputHash !== digest) throw new Error('WORKSPACE_STALE_TURN')
        if (receipt.status === 'interrupted' && internal?.orchestrated) {
          throw new Error('WORKSPACE_TURN_INTERRUPTED')
        }
        return { disposition: 'duplicate', state: (await this.readState(request.conversationId))! }
      }
      const stored = await this.attachments.persist(
        request.conversationId,
        request.attachments ?? []
      )
      if (request.voiceRecordingId) {
        const source = this.options.resolveVoiceRecording?.(request.voiceRecordingId) ?? null
        try {
          if (!source) throw new Error('WORKSPACE_VOICE_UNAVAILABLE')
          stored.push(await this.attachments.persistAudio(request.conversationId, source))
        } catch (error) {
          await this.attachments.remove(stored)
          throw error
        }
      }
      let refs = stored.map((asset) => ({
        id: asset.id,
        kind: asset.mimeType === 'audio/wav' ? ('audio' as const) : ('image' as const),
        mimeType: asset.mimeType,
        size: asset.size,
        ...(asset.name ? { name: asset.name } : {})
      }))
      if (request.retryOfMessageId) {
        const previousUser = [...(held?.messages ?? [])]
          .reverse()
          .find((message) => message.role === 'user')
        refs = previousUser?.attachments?.map(({ previewUrl: _preview, ...ref }) => ref) ?? []
      }
      const now = Date.now()
      const input: WorkspaceQueuedInput = {
        id: request.id,
        conversationId: request.conversationId,
        text: request.text,
        settings,
        projectId,
        createdAt: now,
        ...(request.deliveryMode ? { deliveryMode: request.deliveryMode } : {}),
        ...(refs.length ? { attachments: refs } : {}),
        ...(request.lead ? { lead: request.lead } : {}),
        ...(request.retryOfMessageId ? { retryOfMessageId: request.retryOfMessageId } : {}),
        ...(request.answersToolCallId ? { answersToolCallId: request.answersToolCallId } : {})
      }
      const previousUser = input.retryOfMessageId
        ? [...(held?.messages ?? [])].reverse().find((message) => message.role === 'user')
        : undefined
      const user: StoredConversationMessage = previousUser ?? {
        id: `user-${input.id}`,
        role: 'user',
        content: input.text,
        status: 'complete',
        ...(internal?.userMeta ? { meta: { ...internal.userMeta } } : {}),
        seq: 0,
        createdAt: now
      }
      const assistant: StoredConversationMessage = {
        id: `assistant-${input.id}`,
        role: 'assistant',
        content: '',
        status: 'streaming',
        meta: {
          turnId: input.id,
          admittedSettings: input.settings,
          ...(input.retryOfMessageId
            ? { retryOfMessageId: input.retryOfMessageId, retryText: input.text }
            : {})
        },
        seq: 0,
        createdAt: now
      }

      const db = this.db()
      try {
        await scheduleDbWrite('conversation.workspace.admitDirectly', () =>
          db.transaction(async (tx) => {
            let [workspace] = await tx
              .select()
              .from(conversationWorkspaces)
              .where(eq(conversationWorkspaces.conversationId, request.conversationId))
            if (!workspace) {
              if (!request.create) throw new Error('WORKSPACE_NOT_FOUND')
              await tx.insert(conversations).values({
                id: request.conversationId,
                title: request.create.title,
                projectId: request.create.projectId,
                createdAt: now,
                updatedAt: now
              })
              await tx.insert(conversationWorkspaces).values({
                conversationId: request.conversationId,
                settingsJson: JSON.stringify(input.settings),
                updatedAt: now
              })
              const [inserted] = await tx
                .select()
                .from(conversationWorkspaces)
                .where(eq(conversationWorkspaces.conversationId, request.conversationId))
              workspace = inserted
            }
            if (!workspace || workspace.queueHeld || workspace.activeTurnId)
              throw new Error('WORKSPACE_BUSY')

            for (const attachment of stored)
              await tx.insert(conversationAttachments).values(attachment)

            const messages = await tx
              .select()
              .from(conversationMessages)
              .where(eq(conversationMessages.conversationId, request.conversationId))
              .orderBy(asc(conversationMessages.seq))
            const nextSeq = (messages.at(-1)?.seq ?? -1) + 1

            if (input.retryOfMessageId) {
              const last = messages.at(-1)
              if (
                !last ||
                last.id !== input.retryOfMessageId ||
                last.role !== 'assistant' ||
                last.status !== 'failed'
              )
                throw new Error('WORKSPACE_STALE_TURN')
              await tx
                .delete(conversationMessages)
                .where(
                  and(
                    eq(conversationMessages.conversationId, request.conversationId),
                    eq(conversationMessages.id, last.id)
                  )
                )
              assistant.seq = last.seq
              await tx
                .insert(conversationMessages)
                .values(messageRow(request.conversationId, assistant))
            } else {
              let seq = nextSeq
              if (!messages.length && input.lead) {
                await tx.insert(conversationMessages).values({
                  conversationId: request.conversationId,
                  id: `lead-${input.id}`,
                  role: 'assistant',
                  content: input.lead.text,
                  status: 'complete',
                  meta: JSON.stringify({ leadNote: input.lead.note }),
                  seq: seq++,
                  createdAt: now
                })
              }
              user.seq = seq++
              assistant.seq = seq
              await tx
                .insert(conversationMessages)
                .values([
                  messageRow(request.conversationId, user),
                  messageRow(request.conversationId, assistant)
                ])
              for (const attachment of input.attachments ?? []) {
                await tx.insert(conversationMessageAttachments).values({
                  conversationId: request.conversationId,
                  messageId: user.id,
                  attachmentId: attachment.id
                })
              }
            }

            if (input.answersToolCallId) {
              for (const message of messages) {
                const meta = parseMeta(message.meta)
                const parts = Array.isArray(meta?.parts) ? meta.parts : []
                let changed = false
                for (const part of parts)
                  if (
                    part &&
                    typeof part === 'object' &&
                    'type' in part &&
                    part.type === 'tool-call' &&
                    'id' in part &&
                    part.id === input.answersToolCallId
                  ) {
                    Object.assign(part, { submitted: true })
                    changed = true
                  }
                if (changed)
                  await tx
                    .update(conversationMessages)
                    .set({ meta: JSON.stringify(meta) })
                    .where(
                      and(
                        eq(conversationMessages.conversationId, request.conversationId),
                        eq(conversationMessages.id, message.id)
                      )
                    )
              }
            }

            await tx
              .update(conversationWorkspaces)
              .set({
                status: 'running',
                activeTurnId: input.id,
                runId: null,
                pendingRunJson: null,
                settingsJson: JSON.stringify(input.settings),
                revision: sql`${conversationWorkspaces.revision} + 1`,
                updatedAt: now
              })
              .where(eq(conversationWorkspaces.conversationId, request.conversationId))

            await tx.insert(conversationWorkspaceReceipts).values({
              conversationId: request.conversationId,
              id: input.id,
              inputHash: digest,
              status: 'running',
              createdAt: now,
              updatedAt: now
            })

            await tx
              .update(conversations)
              .set({ updatedAt: now })
              .where(eq(conversations.id, request.conversationId))

            if (
              (held ? held.projectId : input.projectId) === null &&
              !isLocalOnlyOrchestrationWorkspace(workspace) &&
              user.meta?.orchestrationInternal !== true
            ) {
              await tx
                .insert(conversationSyncState)
                .values({ conversationId: request.conversationId, dirtyAt: now, deletedAt: null })
                .onConflictDoUpdate({
                  target: conversationSyncState.conversationId,
                  set: { dirtyAt: now, deletedAt: null }
                })
            }
          })
        )
      } catch (error) {
        await this.attachments.remove(stored)
        throw error
      }

      if (request.voiceRecordingId) {
        void Promise.resolve(this.options.releaseVoiceRecording?.(request.voiceRecordingId)).catch(
          () => undefined
        )
      }

      const state = (await this.changed(request.conversationId, !held))!
      return {
        disposition: 'started',
        turn: {
          input,
          user,
          assistant,
          context: held?.context,
          ...(internal?.orchestrated ? { orchestrated: true } : {})
        },
        state
      }
    })
  }

  async takeNext(conversationId: string): Promise<WorkspaceAdmittedTurn | undefined> {
    return this.serial(conversationId, async () => {
      const state = await this.readState(conversationId)
      if (!state || state.queueHeld || state.activeTurnId) return undefined
      const queue = await this.queue(conversationId)
      const record = queue.peek(conversationId)
      if (!record) return undefined
      const parsedPayload = inputSchema.parse(record.payload)
      const { orchestrated, internalUserMeta: durableUserMeta, ...input } = parsedPayload
      await this.validate(input.settings, input.projectId)
      if (input.projectId !== state.projectId) throw new Error('WORKSPACE_PROJECT_UNAVAILABLE')
      const now = Date.now()
      const previousUser = input.retryOfMessageId
        ? [...state.messages].reverse().find((message) => message.role === 'user')
        : undefined
      const internalMeta =
        durableUserMeta ?? this.internalUserMeta.get(key(conversationId, input.id))
      const user: StoredConversationMessage = previousUser ?? {
        id: `user-${input.id}`,
        role: 'user',
        content: input.text,
        status: 'complete',
        ...(internalMeta ? { meta: { ...internalMeta } } : {}),
        seq: 0,
        createdAt: now
      }
      const assistant: StoredConversationMessage = {
        id: `assistant-${input.id}`,
        role: 'assistant',
        content: '',
        status: 'streaming',
        meta: {
          turnId: input.id,
          admittedSettings: input.settings,
          ...(input.retryOfMessageId
            ? { retryOfMessageId: input.retryOfMessageId, retryText: input.text }
            : {})
        },
        seq: 0,
        createdAt: now
      }
      this.claims.set(key(conversationId, input.id), { input, user, assistant })
      try {
        await queue.shift(conversationId)
      } finally {
        this.claims.delete(key(conversationId, input.id))
      }
      await this.changed(conversationId, true)
      return {
        input,
        user,
        assistant,
        context: state.context,
        ...(orchestrated ? { orchestrated: true } : {})
      }
    })
  }

  async patchExecution(
    conversationId: string,
    turnId: string,
    patch: WorkspaceExecutionProjection
  ): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      if (!row || row.activeTurnId !== turnId) throw new Error('WORKSPACE_STALE_TURN')
      await scheduleDbWrite('conversation.workspace.projection', () =>
        this.db()
          .update(conversationWorkspaces)
          .set({
            ...(patch.status ? { status: patch.status } : {}),
            ...(patch.runId ? { runId: patch.runId } : {}),
            ...(patch.pendingRun === undefined
              ? {}
              : {
                  pendingRunJson:
                    patch.pendingRun === null ? null : JSON.stringify(patch.pendingRun)
                }),
            ...(patch.context ? { contextJson: JSON.stringify(patch.context) } : {}),
            revision: sql`${conversationWorkspaces.revision} + 1`,
            updatedAt: Date.now()
          })
          .where(eq(conversationWorkspaces.conversationId, conversationId))
      )
      return this.changed(conversationId)
    })
  }

  async mutateMessages(
    conversationId: string,
    turnId: string,
    mutate: (messages: StoredConversationMessage[]) => void
  ): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      const conversation = await getConversation(conversationId)
      if (!row || !conversation || row.activeTurnId !== turnId)
        throw new Error('WORKSPACE_STALE_TURN')
      const originals = new Map(
        conversation.messages.map((message) => [
          message.id,
          {
            content: message.content,
            status: message.status,
            meta: message.meta ? JSON.stringify(message.meta) : null
          }
        ])
      )
      mutate(conversation.messages)
      await scheduleDbWrite('conversation.workspace.messages', () =>
        this.db().transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(conversationWorkspaces)
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          if (!current || current.activeTurnId !== turnId) throw new Error('WORKSPACE_STALE_TURN')
          for (const message of conversation.messages) {
            const meta = message.meta ? JSON.stringify(message.meta) : null
            const original = originals.get(message.id)
            if (
              original?.content === message.content &&
              original.status === message.status &&
              original.meta === meta
            )
              continue
            await tx
              .update(conversationMessages)
              .set({ content: message.content, status: message.status, meta })
              .where(
                and(
                  eq(conversationMessages.conversationId, conversationId),
                  eq(conversationMessages.id, message.id)
                )
              )
          }
          await tx
            .update(conversations)
            .set({ updatedAt: Date.now() })
            .where(eq(conversations.id, conversationId))
          await tx
            .update(conversationWorkspaces)
            .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          if (conversation.projectId === null && !isLocalOnlyOrchestrationWorkspace(current)) {
            await tx
              .insert(conversationSyncState)
              .values({ conversationId, dirtyAt: Date.now(), deletedAt: null })
              .onConflictDoUpdate({
                target: conversationSyncState.conversationId,
                set: { dirtyAt: Date.now(), deletedAt: null }
              })
          }
        })
      )
      return this.changed(conversationId, true)
    })
  }

  async finishTurn(
    conversationId: string,
    turnId: string,
    status: ConversationWorkspaceStatus
  ): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      if (!row || row.activeTurnId !== turnId) throw new Error('WORKSPACE_STALE_TURN')
      if (status !== 'idle') (await this.queue(conversationId)).hold(conversationId)
      await scheduleDbWrite('conversation.workspace.finish', () =>
        this.db().transaction(async (tx) => {
          await tx
            .update(conversationWorkspaces)
            .set({
              status,
              activeTurnId: null,
              runId: null,
              pendingRunJson: null,
              queueHeld: status === 'idle' ? row.queueHeld : true,
              revision: sql`${conversationWorkspaces.revision} + 1`,
              updatedAt: Date.now()
            })
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          await tx
            .update(conversationWorkspaceReceipts)
            .set({ status: status === 'idle' ? 'completed' : status, updatedAt: Date.now() })
            .where(
              and(
                eq(conversationWorkspaceReceipts.conversationId, conversationId),
                eq(conversationWorkspaceReceipts.id, turnId)
              )
            )
        })
      )
      return this.changed(conversationId)
    })
  }

  async pause(
    conversationId: string,
    idleStatus: ConversationWorkspaceStatus = 'cancelled',
    options?: { cancelUnclaimedActive?: boolean }
  ): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      if (!row) throw new Error('WORKSPACE_NOT_FOUND')
      this.recoverableQueueConversations.delete(conversationId)
      ;(await this.queue(conversationId)).hold(conversationId)
      const isPreservedRecoverable =
        Boolean(row.activeTurnId) &&
        this.recoverableActiveTurns.get(conversationId) === row.activeTurnId
      if (row.activeTurnId && (isPreservedRecoverable || options?.cancelUnclaimedActive)) {
        const activeTurnId = row.activeTurnId
        this.recoverableActiveTurns.delete(conversationId)
        const now = Date.now()
        const outcome: 'cancelled' | 'interrupted' | 'failed' =
          idleStatus === 'interrupted'
            ? 'interrupted'
            : idleStatus === 'failed'
              ? 'failed'
              : 'cancelled'
        const errorCode =
          outcome === 'interrupted'
            ? 'WORKSPACE_TURN_INTERRUPTED'
            : outcome === 'failed'
              ? 'WORKSPACE_EXECUTION_FAILED'
              : 'WORKSPACE_TURN_CANCELLED'
        await scheduleDbWrite('conversation.workspace.pause', () =>
          this.db().transaction(async (tx) => {
            await interruptActiveTurnInTx(tx, conversationId, activeTurnId, now, outcome, errorCode)
          })
        )
        return this.changed(conversationId, true)
      }
      await scheduleDbWrite('conversation.workspace.pause', () =>
        this.db()
          .update(conversationWorkspaces)
          .set({
            queueHeld: true,
            ...(row.activeTurnId ? {} : { status: idleStatus }),
            revision: sql`${conversationWorkspaces.revision} + 1`,
            updatedAt: Date.now()
          })
          .where(eq(conversationWorkspaces.conversationId, conversationId))
      )
      return this.changed(conversationId)
    })
  }

  async resume(conversationId: string): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      if (!row) throw new Error('WORKSPACE_NOT_FOUND')
      if (row.activeTurnId) throw new Error('WORKSPACE_BUSY')
      await scheduleDbWrite('conversation.workspace.resume', () =>
        this.db()
          .update(conversationWorkspaces)
          .set({
            queueHeld: false,
            status: 'idle',
            revision: sql`${conversationWorkspaces.revision} + 1`,
            updatedAt: Date.now()
          })
          .where(eq(conversationWorkspaces.conversationId, conversationId))
      )
      ;(await this.queue(conversationId)).resume(conversationId)
      return this.changed(conversationId)
    })
  }

  async removeQueuedWithResult(
    conversationId: string,
    queueId: string
  ): Promise<{ removed: boolean; state: ConversationWorkspaceState }> {
    return this.serial(conversationId, async () => {
      const queue = await this.queue(conversationId)
      const existed = queue.list(conversationId).some((record) => record.id === queueId)
      if (existed) {
        await queue.remove(conversationId, queueId)
      }
      return { removed: existed, state: await this.changed(conversationId) }
    })
  }

  async removeQueued(conversationId: string, queueId: string): Promise<ConversationWorkspaceState> {
    const result = await this.removeQueuedWithResult(conversationId, queueId)
    return result.state
  }
  async reorderQueued(
    conversationId: string,
    queueId: string,
    direction: 'up' | 'down'
  ): Promise<ConversationWorkspaceState> {
    if (direction !== 'up' && direction !== 'down') throw new Error('WORKSPACE_INPUT_INVALID')
    return this.serial(conversationId, async () => {
      await (await this.queue(conversationId)).reorder(conversationId, queueId, direction)
      return this.changed(conversationId)
    })
  }

  async listQueuedDetailed(conversationId: string): Promise<
    Array<{
      id: string
      text: string
      priority: number | null
      createdAt: number
      position: number
    }>
  > {
    return this.serial(conversationId, async () => {
      const queue = await this.queue(conversationId)
      return queue.list(conversationId).map((record, index) => ({
        id: record.id,
        text: record.content,
        priority: record.priority ?? null,
        createdAt: record.createdAt,
        position: index
      }))
    })
  }

  async moveQueuedBefore(
    conversationId: string,
    queueId: string,
    beforeId: string | null
  ): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      const queue = await this.queue(conversationId)
      if (!queue.find(queueId)) {
        throw new Error('QUEUE_ITEM_ALREADY_DISPATCHED')
      }
      const moved = await queue.moveBefore(conversationId, queueId, beforeId)
      if (!moved) {
        throw new Error('WORKSPACE_INPUT_INVALID')
      }
      return this.changed(conversationId)
    })
  }

  /**
   * Atomically claims and removes a queued item for immediate live steering.
   * Fails closed with `QUEUE_ITEM_ALREADY_DISPATCHED` if the item was already dequeued.
   */
  async consumeQueuedForSteer(
    conversationId: string,
    queueId: string
  ): Promise<{ id: string; text: string; state: ConversationWorkspaceState }> {
    return this.serial(conversationId, async () => {
      const queue = await this.queue(conversationId)
      const record = queue.find(queueId)
      if (!record || record.sessionId !== conversationId) {
        throw new Error('QUEUE_ITEM_ALREADY_DISPATCHED')
      }
      const removed = await queue.remove(conversationId, queueId)
      if (!removed) {
        throw new Error('QUEUE_ITEM_ALREADY_DISPATCHED')
      }
      const state = await this.changed(conversationId)
      return { id: removed.id, text: removed.content, state }
    })
  }
  async promoteQueued(
    conversationId: string,
    queueId: string
  ): Promise<ConversationWorkspaceState> {
    return this.serial(conversationId, async () => {
      await (await this.queue(conversationId)).promote(conversationId, queueId)
      return this.changed(conversationId)
    })
  }

  async updateQueued(request: WorkspaceUpdateQueuedRequest): Promise<ConversationWorkspaceState> {
    if (
      request.deliveryMode !== undefined &&
      request.deliveryMode !== 'steer' &&
      request.deliveryMode !== 'queue'
    ) {
      throw new Error('WORKSPACE_INPUT_INVALID')
    }
    return this.serial(request.conversationId, async () => {
      const queue = await this.queue(request.conversationId)
      const record = queue.find(request.queueId)
      if (!record || record.sessionId !== request.conversationId)
        throw new Error('WORKSPACE_NOT_FOUND')
      const input = inputSchema.parse(record.payload)
      const text = request.text !== undefined ? request.text.trim() : input.text
      if (!text) throw new Error('WORKSPACE_INPUT_INVALID')
      if (!isContextInputProviderSafe(text)) throw new Error('WORKSPACE_INPUT_INVALID')

      const newStored = request.attachments?.length
        ? await this.attachments.persist(request.conversationId, request.attachments)
        : []

      const existingRefs = input.attachments ?? []
      const keptRefs = request.keptAttachmentIds
        ? existingRefs.filter((ref) => request.keptAttachmentIds!.includes(ref.id))
        : existingRefs

      // The attachment store keeps images only.
      const newRefs = newStored.map((item) => ({
        id: item.id,
        kind: 'image' as const,
        mimeType: item.mimeType,
        size: item.size,
        ...(item.name ? { name: item.name } : {})
      }))

      const combinedAttachments = [...keptRefs, ...newRefs]
      const deliveryMode =
        request.deliveryMode !== undefined ? request.deliveryMode : input.deliveryMode

      const updatedInput: WorkspaceQueuedInput = {
        ...input,
        text,
        ...(deliveryMode ? { deliveryMode } : {}),
        ...(combinedAttachments.length ? { attachments: combinedAttachments } : {})
      }
      if (!combinedAttachments.length) delete updatedInput.attachments
      if (!deliveryMode) delete updatedInput.deliveryMode

      record.payload = updatedInput
      record.content = updatedInput.text
      const digest = createHash('sha256').update(JSON.stringify(updatedInput)).digest('hex')
      record.inputHash = digest

      await scheduleDbWrite('conversation.workspace.update-queued', () =>
        this.db().transaction(async (tx) => {
          await tx
            .update(conversationQueuedInputs)
            .set({
              inputJson: JSON.stringify(updatedInput),
              inputHash: digest
            })
            .where(
              and(
                eq(conversationQueuedInputs.conversationId, request.conversationId),
                eq(conversationQueuedInputs.id, request.queueId)
              )
            )
          await tx
            .update(conversationWorkspaces)
            .set({ revision: sql`${conversationWorkspaces.revision} + 1`, updatedAt: Date.now() })
            .where(eq(conversationWorkspaces.conversationId, request.conversationId))
        })
      )

      if (deliveryMode === 'steer' && record.priority === undefined) {
        await queue.promote(request.conversationId, request.queueId)
      }

      return this.changed(request.conversationId)
    })
  }

  /**
   * Atomically persists the assistant snapshot carrying the injected steer part, removes the
   * pending steer input from the queue if its content still matches the consumed text, marks
   * its receipt completed, and broadcasts updated state.
   */
  async consumeSteer(
    conversationId: string,
    turnId: string,
    steerId: string,
    assistantSnapshot?: StoredConversationMessage,
    consumedText?: string
  ): Promise<ConversationWorkspaceState | null> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      if (!row || row.activeTurnId !== turnId) return null
      const conversation = assistantSnapshot ? await getConversation(conversationId) : null
      const queue = await this.queue(conversationId)
      const existing = queue.find(steerId)
      const shouldConsumeQueueItem =
        Boolean(existing) &&
        (consumedText === undefined || inputSchema.parse(existing!.payload).text === consumedText)
      if (!shouldConsumeQueueItem && !assistantSnapshot) return this.readState(conversationId)

      const now = Date.now()
      let stale = false
      let removedQueueRow = false
      await scheduleDbWrite('conversation.workspace.consume-steer', () =>
        this.db().transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(conversationWorkspaces)
            .where(eq(conversationWorkspaces.conversationId, conversationId))
          if (!current || current.activeTurnId !== turnId) {
            stale = true
            return
          }
          if (assistantSnapshot) {
            const meta = assistantSnapshot.meta ? JSON.stringify(assistantSnapshot.meta) : null
            await tx
              .update(conversationMessages)
              .set({
                content: assistantSnapshot.content,
                status: assistantSnapshot.status,
                meta
              })
              .where(
                and(
                  eq(conversationMessages.conversationId, conversationId),
                  eq(conversationMessages.id, assistantSnapshot.id)
                )
              )
            await tx
              .update(conversations)
              .set({ updatedAt: now })
              .where(eq(conversations.id, conversationId))
            if (conversation?.projectId === null && !isLocalOnlyOrchestrationWorkspace(row)) {
              await tx
                .insert(conversationSyncState)
                .values({ conversationId, dirtyAt: now, deletedAt: null })
                .onConflictDoUpdate({
                  target: conversationSyncState.conversationId,
                  set: { dirtyAt: now, deletedAt: null }
                })
            }
          }
          if (shouldConsumeQueueItem) {
            const [currentRow] = await tx
              .select()
              .from(conversationQueuedInputs)
              .where(
                and(
                  eq(conversationQueuedInputs.conversationId, conversationId),
                  eq(conversationQueuedInputs.id, steerId)
                )
              )
            const storedMatches =
              currentRow &&
              (consumedText === undefined ||
                inputSchema.parse(JSON.parse(currentRow.inputJson)).text === consumedText)
            if (storedMatches) {
              await tx
                .delete(conversationQueuedInputs)
                .where(
                  and(
                    eq(conversationQueuedInputs.conversationId, conversationId),
                    eq(conversationQueuedInputs.id, steerId)
                  )
                )
              await tx
                .update(conversationWorkspaceReceipts)
                .set({ status: 'completed', updatedAt: now })
                .where(
                  and(
                    eq(conversationWorkspaceReceipts.conversationId, conversationId),
                    eq(conversationWorkspaceReceipts.id, steerId)
                  )
                )
              removedQueueRow = true
            }
          }
          if (assistantSnapshot || removedQueueRow) {
            await tx
              .update(conversationWorkspaces)
              .set({
                revision: sql`${conversationWorkspaces.revision} + 1`,
                updatedAt: now
              })
              .where(eq(conversationWorkspaces.conversationId, conversationId))
          }
        })
      )
      if (stale) return null
      if (removedQueueRow) {
        // Drop cached queue so readState reloads the exact post-transaction SQLite queue.
        this.queues.delete(conversationId)
      }
      if (assistantSnapshot || removedQueueRow) {
        return this.changed(conversationId, Boolean(assistantSnapshot))
      }
      return this.readState(conversationId)
    })
  }

  async getModelAttachments(input: WorkspaceQueuedInput): Promise<IntelligenceMessageAttachment[]> {
    // Images only: no adapter carries audio, and a voice turn's text already is its transcript.
    const refs = (input.attachments ?? []).filter((ref) => ref.kind === 'image')
    if (!refs.length) return []
    const records = await this.db()
      .select()
      .from(conversationAttachments)
      .where(
        and(
          eq(conversationAttachments.conversationId, input.conversationId),
          inArray(
            conversationAttachments.id,
            refs.map((ref) => ref.id)
          )
        )
      )
    if (records.length !== refs.length) throw new Error('WORKSPACE_ATTACHMENT_UNSAFE')
    const byId = new Map(records.map((record) => [record.id, record]))
    return Promise.all(refs.map((ref) => this.attachments.toModel(byId.get(ref.id)!)))
  }

  async fork(
    raw: WorkspaceForkRequest & { allowPortableFallback?: boolean }
  ): Promise<ConversationWorkspaceState> {
    const request = z
      .object({
        conversationId: idSchema,
        messageId: idSchema.optional(),
        mode: z.enum(['chat', 'agent']).optional(),
        profileId: idSchema.optional(),
        allowPortableFallback: z.boolean().optional()
      })
      .strict()
      .parse(raw)
    return this.serial(request.conversationId, async () => {
      const source = await getConversation(request.conversationId)
      const state = await this.readState(request.conversationId)
      if (!source || !state) throw new Error('WORKSPACE_NOT_FOUND')
      if (state.activeTurnId) throw new Error('WORKSPACE_FORK_BUSY')
      let prefix = source.messages
      let anchorMessage: StoredConversationMessage | undefined
      if (request.messageId) {
        const index = prefix.findIndex((message) => message.id === request.messageId)
        const anchor = prefix[index]
        if (!anchor || anchor.role !== 'assistant' || anchor.status !== 'complete')
          throw new Error('WORKSPACE_FORK_ANCHOR_INVALID')
        anchorMessage = anchor
        prefix = prefix.slice(0, index + 1)
      }
      if (prefix.some((message) => message.status === 'streaming'))
        throw new Error('WORKSPACE_FORK_ANCHOR_INVALID')
      const pointer = await getLocalAiCliSessionForConversation(source.id)
      const isPiNativePointer = pointer?.provider === 'pi'
      const rawNativeAnchor =
        anchorMessage?.meta && typeof anchorMessage.meta.nativeEntryId === 'string'
          ? anchorMessage.meta.nativeEntryId.trim()
          : ''
      const nativeAnchor = rawNativeAnchor || undefined
      let usePortableWatermarkFallback = false
      if (isPiNativePointer && request.messageId && !nativeAnchor) {
        if (request.allowPortableFallback) {
          usePortableWatermarkFallback = true
        } else {
          throw new Error('WORKSPACE_FORK_NATIVE_UNSAFE')
        }
      }
      const childId = randomUUID()
      const cloned = cloneMessagesForFork(prefix, randomUUID)
      const settings: ConversationWorkspaceSettings = {
        ...state.settings,
        ...(request.mode ? { mode: request.mode } : {}),
        ...(request.profileId ? { profileId: request.profileId } : {})
      }
      // Clear stale cross-CLI provider/model when branching into an external CLI scheduler.
      const childExternalKind =
        settings.mode === 'agent' ? resolveCliProfileKind(settings.profileId) : null
      if (childExternalKind) {
        const expectedProviderId = cliProviderIdForKind(childExternalKind)
        if (settings.providerId !== expectedProviderId) {
          delete settings.providerId
          delete settings.model
        }
      }
      const completedTurns = new Set(
        prefix
          .filter((message) => message.role === 'assistant' && message.status === 'complete')
          .flatMap((message) =>
            typeof message.meta?.turnId === 'string' ? [message.meta.turnId] : []
          )
      )
      const evidence = await fileReviewService.buildForkEvidenceRows(
        source.id,
        childId,
        completedTurns
      )
      const links = await this.db()
        .select()
        .from(conversationMessageAttachments)
        .where(eq(conversationMessageAttachments.conversationId, source.id))
      const selectedLinks = links.filter((link) => cloned.messageIds.has(link.messageId))
      const assetIds = [...new Set(selectedLinks.map((link) => link.attachmentId))]
      const sourceAssets = assetIds.length
        ? await this.db()
            .select()
            .from(conversationAttachments)
            .where(
              and(
                eq(conversationAttachments.conversationId, source.id),
                inArray(conversationAttachments.id, assetIds)
              )
            )
        : []
      if (sourceAssets.length !== assetIds.length) throw new Error('WORKSPACE_FORK_ANCHOR_INVALID')
      const copiedAssets: StoredWorkspaceAttachment[] = []
      let native: PreparedPiNativeFork | undefined
      try {
        for (const asset of sourceAssets)
          copiedAssets.push(await this.attachments.clone(asset, childId))
        if (isPiNativePointer && pointer && !childExternalKind && !usePortableWatermarkFallback) {
          const root = source.projectId
            ? (await getProject(source.projectId))?.rootPath
            : await resolveConversationWorkspaceRoot(source.id)
          if (!root) throw new Error('WORKSPACE_PROJECT_UNAVAILABLE')
          try {
            native = await preparePiNativeFork(pointer, await realpath(root), nativeAnchor)
          } catch (nativeError) {
            if (request.allowPortableFallback && request.messageId) {
              usePortableWatermarkFallback = true
              native = undefined
            } else {
              throw nativeError
            }
          }
        }
        const assetMap = new Map(
          sourceAssets.map((asset, index) => [asset.id, copiedAssets[index]!.id])
        )
        const now = Date.now()
        await scheduleDbWrite('conversation.workspace.fork', () =>
          this.db().transaction(async (tx) => {
            const [current] = await tx
              .select()
              .from(conversationWorkspaces)
              .where(eq(conversationWorkspaces.conversationId, source.id))
            if (!current || current.activeTurnId || current.revision !== state.revision)
              throw new Error('WORKSPACE_FORK_BUSY')
            await tx.insert(conversations).values({
              id: childId,
              projectId: source.projectId,
              title: source.title,
              createdAt: now,
              updatedAt: now
            })
            if (cloned.messages.length)
              await tx
                .insert(conversationMessages)
                .values(
                  cloned.messages.map((message, seq) => messageRow(childId, { ...message, seq }))
                )
            await tx.insert(conversationWorkspaces).values({
              conversationId: childId,
              settingsJson: JSON.stringify(settings),
              updatedAt: now
            })
            for (const asset of copiedAssets) await tx.insert(conversationAttachments).values(asset)
            for (const relation of selectedLinks)
              await tx.insert(conversationMessageAttachments).values({
                conversationId: childId,
                messageId: cloned.messageIds.get(relation.messageId)!,
                attachmentId: assetMap.get(relation.attachmentId)!
              })
            if (evidence.length) await tx.insert(conversationFileReviews).values(evidence)
            if (native && pointer)
              await tx.insert(localAiCliSessions).values({
                ...pointer,
                id: randomUUID(),
                conversationId: childId,
                nativeSessionId: native.nativeSessionId,
                expectedHeadId: native.expectedHeadId,
                origin: 'tuff',
                state: 'available',
                createdAt: now,
                updatedAt: now,
                lastSeenAt: now
              })
            if (source.projectId === null) {
              await tx
                .insert(conversationSyncState)
                .values({ conversationId: childId, dirtyAt: now, deletedAt: null })
            }
            await native?.verifySource()
          })
        )
        return await this.changed(childId, true)
      } catch (error) {
        await this.attachments.remove(copiedAssets)
        await native?.cleanup()
        throw error
      } finally {
        native?.release()
      }
    })
  }

  async withIdleConversation<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    return this.serial(conversationId, async () => {
      const row = await this.workspaceRow(conversationId)
      if (row?.activeTurnId) throw new Error('WORKSPACE_BUSY')
      return operation()
    })
  }

  async cleanup(conversationId: string): Promise<void> {
    await this.serial(conversationId, async () => {
      const [existing] = await this.db()
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, conversationId))
      if (existing) return
      await this.attachments.cleanupOwner(conversationId)
      this.queues.delete(conversationId)
      const prefix = `${conversationId}\0`
      for (const metaKey of this.internalUserMeta.keys()) {
        if (metaKey.startsWith(prefix)) this.internalUserMeta.delete(metaKey)
      }
      this.recoverableActiveTurns.delete(conversationId)
      this.recoverableQueueConversations.delete(conversationId)
      this.startupInterruptedConversations.delete(conversationId)
    })
  }
}

type MainDbTransaction = Parameters<Parameters<MainDatabase['transaction']>[0]>[0]

function key(conversationId: string, id: string): string {
  return `${conversationId}\0${id}`
}
function isLocalOnlyOrchestrationWorkspace(
  row: { sessionRole?: string | null; parentSessionId?: string | null } | null | undefined
): boolean {
  return Boolean(row && (row.sessionRole === 'worker' || row.parentSessionId))
}
function safeJsonParse(value: string | null): unknown {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}
function parseMeta(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined
  const parsed: unknown = JSON.parse(value)
  return z.record(z.string(), z.unknown()).parse(parsed)
}
function parseMetaSafe(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined
  const parsed = safeJsonParse(value)
  const result = z.record(z.string(), z.unknown()).safeParse(parsed)
  return result.success ? result.data : undefined
}
function resolveAutoResumeOption(
  option: boolean | (() => boolean) | undefined,
  fallback: boolean
): boolean {
  if (typeof option === 'function') {
    try {
      return Boolean(option())
    } catch {
      return fallback
    }
  }
  if (typeof option === 'boolean') return option
  return fallback
}
function readRecoveryAttempts(meta: Record<string, unknown> | undefined): number {
  const value = meta?.recoveryAttempts
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0
}
function findActiveAssistantAndUser(
  messages: StoredConversationMessage[],
  activeTurnId: string
): { assistant: StoredConversationMessage; user: StoredConversationMessage } | null {
  const assistant =
    messages.find(
      (message) =>
        message.role === 'assistant' &&
        message.status === 'streaming' &&
        (message.id === `assistant-${activeTurnId}` || message.meta?.turnId === activeTurnId)
    ) ??
    messages.findLast((message) => message.role === 'assistant' && message.status === 'streaming')
  if (!assistant) return null
  const user =
    messages.find((message) => message.role === 'user' && message.id === `user-${activeTurnId}`) ??
    messages.findLast((message) => message.role === 'user' && message.seq < assistant.seq)
  if (!user) return null
  return { assistant, user }
}
async function interruptActiveTurnInTx(
  tx: MainDbTransaction,
  conversationId: string,
  activeTurnId: string,
  now: number,
  outcome: 'interrupted' | 'cancelled' | 'failed',
  errorCode: string
): Promise<void> {
  await tx
    .update(conversationWorkspaces)
    .set({
      queueHeld: true,
      status: outcome,
      activeTurnId: null,
      runId: null,
      pendingRunJson: null,
      revision: sql`${conversationWorkspaces.revision} + 1`,
      updatedAt: now
    })
    .where(eq(conversationWorkspaces.conversationId, conversationId))
  await tx
    .update(conversationWorkspaceReceipts)
    .set({ status: outcome, updatedAt: now })
    .where(
      and(
        eq(conversationWorkspaceReceipts.conversationId, conversationId),
        eq(conversationWorkspaceReceipts.id, activeTurnId)
      )
    )
  const streamingRows = await tx
    .select()
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.status, 'streaming')
      )
    )
  for (const row of streamingRows) {
    const meta = parseMetaSafe(row.meta)
    await tx
      .update(conversationMessages)
      .set({
        status: 'failed',
        meta: JSON.stringify({
          ...meta,
          outcome,
          errorCode
        })
      })
      .where(
        and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.id, row.id)
        )
      )
  }
}
function messageRow(conversationId: string, message: StoredConversationMessage) {
  return {
    id: message.id,
    conversationId,
    role: message.role,
    content: message.content,
    status: message.status,
    meta: message.meta ? JSON.stringify(message.meta) : null,
    seq: message.seq,
    createdAt: message.createdAt
  }
}
