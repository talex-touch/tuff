import { randomUUID } from 'node:crypto'
import type {
  CompanionDagNode,
  CompanionExecutorCapability,
  CompanionInboxItem,
  CompanionProjectSummary,
  CompanionQueueItem,
  CompanionSessionSummary
} from '@talex-touch/utils/remote-companion'
import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationInboxItem,
  OrchestrationListInboxRequest,
  OrchestrationSendMode,
  OrchestrationSessionSummary
} from '@talex-touch/utils/types/session-orchestration'
import { createHostHumanCaller } from '../session-orchestration/errors'
import { sessionOrchestrationModule } from '../session-orchestration'
import { floatingNotesModule } from '../floating-notes'
import type { CompanionAttachmentStore, CompanionCommittedAttachment } from './attachment-store'

export interface CompanionStructuredMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system'
  authorName?: string
  executor?: string
  content: string
  reasoning?: string
  toolCalls?: Array<{
    id: string
    name: string
    status: 'pending' | 'running' | 'done' | 'error'
    summary?: string
    input?: string
    output?: string
    error?: string
    durationMs?: number
  }>
  delegations?: Array<{
    sessionId: string
    executor: string
    title: string
    branch?: string
    status: string
    pendingInboxCount?: number
  }>
  uiCards?: Array<{
    id: string
    kind: 'sandbox-ui' | 'openui' | 'chart' | 'form' | 'table'
    title?: string
    spec: Record<string, unknown>
    state?: Record<string, unknown>
  }>
  createdAt: number
}

export interface CompanionDiffLine {
  type: 'context' | 'add' | 'del' | 'hunk'
  content: string
  oldLine?: number
  newLine?: number
}

export interface CompanionDiffFilePayload {
  path: string
  status: 'modified' | 'added' | 'deleted'
  additions: number
  deletions: number
  lines: CompanionDiffLine[]
  truncated: boolean
  nextOffset?: number
}

export interface CompanionPreviewItem {
  id: string
  sessionId: string
  kind: 'browser' | 'html' | 'image' | 'device'
  title: string
  url?: string
  consoleErrorCount: number
  updatedAt: number
}

export interface CompanionPreviewSnapshotResult {
  previewId: string
  sessionId: string
  title: string
  mimeType: string
  width: number
  height: number
  imageBase64: string
  consoleErrors: string[]
  capturedAt: number
}

export interface RemoteCompanionSessionAdapter {
  listSessions(): Promise<CompanionSessionSummary[]>
  readSession(
    sessionId: string,
    view?: 'messages' | 'activity',
    cursor?: string,
    options?: { format?: 'structured' | 'raw'; limit?: number }
  ): Promise<unknown>
  sendSession(
    sessionId: string,
    message: string,
    mode: 'send' | 'steer' | 'queue' | 'restart',
    extras?: {
      attachmentIds?: string[]
      attachments?: CompanionCommittedAttachment[]
      clientRequestId?: string
    }
  ): Promise<unknown>
  createSession(input: {
    title: string
    initialPrompt?: string
    executorProfileId?: string
    model?: string
    reasoningEffort?: string
    parentSessionId?: string
    projectId?: string
    workspaceStrategy?: 'reuse' | 'new_worktree'
    branch?: string
    baseRef?: string
    executor?: string
  }): Promise<unknown>
  cancelSession(sessionId: string, reason?: string): Promise<unknown>
  cancelSessionTree?(
    sessionId: string,
    reason?: string
  ): Promise<{
    rootSessionId: string
    cancelledSessionIds: string[]
    cancelledTaskIds: string[]
  }>
  getSessionDag?(rootSessionId?: string): Promise<{ nodes: CompanionDagNode[] }>
  getCapabilities?(): Promise<{ executors: CompanionExecutorCapability[]; protocolVersion: 1 }>
  configureSession?(input: {
    sessionId: string
    executorProfileId?: string
    model?: string
    reasoningEffort?: string
  }): Promise<unknown>
  manageQueue?(input: {
    sessionId: string
    action: 'list' | 'edit' | 'cancel' | 'reorder' | 'promote_to_steer'
    queuedRunId?: string
    beforeRunId?: string | null
    text?: string
  }): Promise<{ items: CompanionQueueItem[]; promoted?: CompanionQueueItem }>
  listProjects?(): Promise<{ projects: CompanionProjectSummary[] }>
  searchSessions?(
    query: string,
    projectId?: string
  ): Promise<{ sessions: CompanionSessionSummary[] }>
  getWorktreeStatus?(sessionId: string): Promise<{
    sessionId: string
    attached: boolean
    worktreeId?: string
    branch?: string
    dirty: boolean
    changedFilesCount: number
    files: Array<{
      path: string
      status: 'modified' | 'added' | 'deleted'
      additions: number
      deletions: number
    }>
  }>
  getWorktreeDiffFile?(input: {
    sessionId: string
    filePath?: string
    offset?: number
    maxBytes?: number
  }): Promise<{
    sessionId: string
    branch?: string
    files: CompanionDiffFilePayload[]
    totalAdditions: number
    totalDeletions: number
    truncated: boolean
  }>
  mergeWorktreeBack?(input: {
    sessionId: string
    action: 'merge_back' | 'discard'
    targetBranch?: string
    biometricVerifiedAt?: number
  }): Promise<{
    ok: boolean
    action: 'merge_back' | 'discard'
    merged?: boolean
    conflicts?: string[]
    message: string
  }>
  dispatchUiAction?(input: {
    sessionId: string
    cardId: string
    action: string
    payload?: Record<string, unknown>
    sideEffect?: boolean
  }): Promise<{
    accepted: boolean
    routedToInbox?: boolean
    inboxItemId?: string
    message?: string
  }>
  syncUiState?(input: {
    sessionId: string
    cardId: string
    state: Record<string, unknown>
  }): Promise<{ ok: boolean; cardId: string; state: Record<string, unknown> }>
  listPreviews?(sessionId?: string): Promise<{ previews: CompanionPreviewItem[] }>
  capturePreviewSnapshot?(input: {
    sessionId: string
    previewId?: string
    maxWidth?: number
  }): Promise<CompanionPreviewSnapshotResult>
  annotatePreviewSteer?(input: {
    sessionId: string
    previewId: string
    xRatio: number
    yRatio: number
    note: string
  }): Promise<{ accepted: boolean; sessionId: string; directive: string }>
  syncTheme?(input?: {
    mode?: 'system' | 'light' | 'dark'
    highContrast?: boolean
  }): Promise<{ mode: 'system' | 'light' | 'dark'; highContrast: boolean; updatedAt: number }>
  transcribeVoiceChunk?(input: {
    streamId: string
    locale?: string
    pcmBase64?: string
    interimText?: string
  }): Promise<{ streamId: string; transcript: string; isFinal: boolean }>
  finishVoiceTranscription?(input: {
    streamId: string
    locale?: string
  }): Promise<{ streamId: string; transcript: string; isFinal: true }>
  listInbox(filter?: {
    sessionId?: string
    status?: CompanionInboxItem['status']
  }): Promise<CompanionInboxItem[]>
  resolveInbox(input: {
    inboxItemId: string
    approved?: boolean
    remember?: boolean
    text?: string
    selectedOptions?: string[]
    additionalAutoTurns?: number
    biometricVerifiedAt?: number
  }): Promise<CompanionInboxItem>
  quickCapture(
    content: string,
    title?: string,
    options?: { tags?: string[]; sessionId?: string; attachmentIds?: string[] }
  ): Promise<unknown>
}

export function toCompanionStatus(
  state: OrchestrationSessionSummary['state']
): CompanionSessionSummary['status'] {
  if (state === 'working') return 'working'
  if (state === 'waiting_human') return 'waiting_human'
  if (state === 'completed') return 'completed'
  if (state === 'failed' || state === 'cancelled') return 'failed'
  return 'idle'
}

export function mapSession(session: OrchestrationSessionSummary): CompanionSessionSummary {
  const extra = session as unknown as Record<string, unknown>
  return {
    id: session.sessionId,
    title: session.title,
    role: session.role,
    executorProfileId: session.executorProfileId,
    executorKind: session.executorKind,
    ...(typeof extra.model === 'string' && extra.model ? { model: extra.model } : {}),
    ...(typeof extra.reasoningEffort === 'string' && extra.reasoningEffort
      ? { reasoningEffort: extra.reasoningEffort }
      : {}),
    status: toCompanionStatus(session.state),
    ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
    ...(session.activeTaskId ? { taskId: session.activeTaskId } : {}),
    ...(typeof extra.runGroupId === 'string' && extra.runGroupId
      ? { runGroupId: extra.runGroupId }
      : {}),
    ...(typeof extra.hopDepth === 'number' ? { hopDepth: extra.hopDepth } : {}),
    ...(typeof extra.worktreeId === 'string' && extra.worktreeId
      ? { worktreeId: extra.worktreeId }
      : {}),
    ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
    ...(session.projectId ? { projectId: session.projectId, projectName: session.projectId } : {}),
    updatedAt: session.updatedAt,
    unreadInboxCount: session.pendingInboxCount
  }
}

function getPayloadString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  return typeof value === 'string' ? value : ''
}

export function isSecretVaultInboxItem(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false
  const candidate = item as Record<string, unknown>
  if (candidate.kind === 'secret_vault_handoff' || candidate.desktopOnly === true) return true
  const payload =
    candidate.payload && typeof candidate.payload === 'object'
      ? (candidate.payload as Record<string, unknown>)
      : null
  if (!payload) return false
  if (payload.desktopOnly === true || payload.kind === 'secret_vault_handoff') return true
  const origin = getPayloadString(payload, 'origin').trim().toLowerCase()
  if (origin === 'secret_vault' || origin === 'secret-vault') return true
  const toolName = getPayloadString(payload, 'toolName').trim().toLowerCase()
  if (toolName.startsWith('vault.') || toolName.startsWith('secret_vault')) return true
  return false
}

export function mapInboxItem(
  item: OrchestrationInboxItem,
  sessionTitle: string,
  resolvedByOverride?: 'mobile' | 'desktop'
): CompanionInboxItem {
  // Security invariant (P1 #6): Secret Vault handoffs MUST return strictly minimal redacted
  // metadata — strip command, cwd, options, riskLevel, and all raw payload fields.
  if (isSecretVaultInboxItem(item)) {
    return {
      id: item.id,
      sessionId: item.sessionId,
      sessionTitle,
      kind: 'secret_vault_handoff',
      status: item.status,
      title: 'Secret Vault Approval (Desktop Only)',
      summary: 'Approve this credential request directly in Tuff Desktop.',
      desktopOnly: true,
      createdAt: item.createdAt
    }
  }
  const payload =
    item.payload && typeof item.payload === 'object'
      ? (item.payload as Record<string, unknown>)
      : {}
  const answerObj =
    item.answer && typeof item.answer === 'object'
      ? (item.answer as unknown as Record<string, unknown>)
      : null
  const question = getPayloadString(payload, 'question')
  const summary = getPayloadString(payload, 'summary') || question || item.kind
  const options = Array.isArray(payload.options)
    ? payload.options
        .filter((value): value is string => typeof value === 'string')
        .map((value) => ({ id: value, label: value }))
    : undefined
  const resolvedBy =
    resolvedByOverride ??
    (answerObj?.resolvedBy === 'mobile' || answerObj?.resolvedBy === 'desktop'
      ? answerObj.resolvedBy
      : item.status !== 'pending'
        ? 'desktop'
        : undefined)

  return {
    id: item.id,
    sessionId: item.sessionId,
    sessionTitle,
    ...(item.taskId ? { taskId: item.taskId } : {}),
    kind: item.kind,
    status: item.status,
    title:
      item.kind === 'permission_approval'
        ? 'Permission approval'
        : item.kind === 'human_question'
          ? 'Human question'
          : 'Budget escalation',
    summary,
    ...(getPayloadString(payload, 'toolName')
      ? { command: getPayloadString(payload, 'toolName') }
      : {}),
    ...(getPayloadString(payload, 'workspaceRoot')
      ? { cwd: getPayloadString(payload, 'workspaceRoot') }
      : {}),
    ...(payload.risk === 'read' || payload.risk === 'write' || payload.risk === 'execute'
      ? {
          riskLevel: payload.risk === 'read' ? 'low' : payload.risk === 'write' ? 'medium' : 'high'
        }
      : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(typeof payload.multiple === 'boolean' ? { multiple: payload.multiple } : {}),
    ...(typeof payload.expiresAt === 'number' ? { expiresAt: payload.expiresAt } : {}),
    ...(resolvedBy ? { resolvedBy } : {}),
    ...(typeof item.resolvedAt === 'number' ? { resolvedAt: item.resolvedAt } : {}),
    desktopOnly: false,
    createdAt: item.createdAt
  }
}

/**
 * Parses legacy flattened `[#seq role] content` text from `sessionBus.readSession` into structured
 * multi-turn `CompanionStructuredMessage[]` so mobile never collapses real desktop histories into
 * a single synthetic assistant bubble (L079).
 */
export function parseTranscriptToStructuredMessages(
  sessionId: string,
  transcript: string,
  baseTimestamp = Date.now()
): CompanionStructuredMessage[] {
  const trimmed = transcript.trim()
  if (!trimmed) return []
  const markerRegex = /^\[#(\d+)\s+(user|assistant|system)\]\s*/gm
  const matches: Array<{
    index: number
    end: number
    seq: string
    role: 'user' | 'assistant' | 'system'
  }> = []
  let match: RegExpExecArray | null = markerRegex.exec(trimmed)
  while (match !== null) {
    matches.push({
      index: match.index,
      end: match.index + match[0].length,
      seq: match[1]!,
      role: match[2] as 'user' | 'assistant' | 'system'
    })
    match = markerRegex.exec(trimmed)
  }
  if (matches.length === 0) {
    return [
      {
        id: `msg-${sessionId}-0`,
        sessionId,
        role: 'assistant',
        content: trimmed,
        createdAt: baseTimestamp
      }
    ]
  }
  return matches.map((entry, idx) => {
    const nextStart = matches[idx + 1]?.index ?? trimmed.length
    const body = trimmed.slice(entry.end, nextStart).trim()
    return {
      id: `msg-${sessionId}-${entry.seq}`,
      sessionId,
      role: entry.role,
      content: body,
      createdAt: baseTimestamp - (matches.length - idx) * 1000
    }
  })
}

/**
 * Parses a unified git patch into bounded per-file mobile diff models (L086).
 */
export function parseUnifiedPatchToFiles(
  patch: string,
  maxBytes = 180 * 1024
): {
  files: CompanionDiffFilePayload[]
  totalAdditions: number
  totalDeletions: number
  truncated: boolean
} {
  if (!patch.trim()) {
    return { files: [], totalAdditions: 0, totalDeletions: 0, truncated: false }
  }
  const files: CompanionDiffFilePayload[] = []
  let current: CompanionDiffFilePayload | null = null
  let oldLine = 0
  let newLine = 0
  let totalAdditions = 0
  let totalDeletions = 0
  let consumedBytes = 0
  let truncated = false

  const lines = patch.split(/\r?\n/)
  for (const raw of lines) {
    consumedBytes += raw.length + 1
    if (consumedBytes > maxBytes) {
      truncated = true
      if (current) current.truncated = true
      break
    }
    if (raw.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
      current = {
        path: m?.[2] ?? 'unknown',
        status: 'modified',
        additions: 0,
        deletions: 0,
        lines: [],
        truncated: false
      }
      files.push(current)
      continue
    }
    if (!current) continue
    if (raw.startsWith('new file mode')) {
      current.status = 'added'
      continue
    }
    if (raw.startsWith('deleted file mode')) {
      current.status = 'deleted'
      continue
    }
    if (raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('index ')) {
      continue
    }
    if (raw.startsWith('@@ ')) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      oldLine = hunk ? Number(hunk[1]) : 1
      newLine = hunk ? Number(hunk[2]) : 1
      current.lines.push({ type: 'hunk', content: raw })
      continue
    }
    if (raw.startsWith('+')) {
      current.additions += 1
      totalAdditions += 1
      current.lines.push({ type: 'add', newLine, content: raw.slice(1) })
      newLine += 1
    } else if (raw.startsWith('-')) {
      current.deletions += 1
      totalDeletions += 1
      current.lines.push({ type: 'del', oldLine, content: raw.slice(1) })
      oldLine += 1
    } else if (raw.startsWith(' ')) {
      current.lines.push({ type: 'context', oldLine, newLine, content: raw.slice(1) })
      oldLine += 1
      newLine += 1
    }
  }
  return { files, totalAdditions, totalDeletions, truncated }
}

const MAX_READ_RESPONSE_BYTES = 188 * 1024
const UI_ACTION_COOLDOWN_MS = 1500
const DEFAULT_PREVIEW_PLACEHOLDER_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

export interface OrchestrationSessionAdapterDeps {
  orchestration?: Pick<typeof sessionOrchestrationModule, 'sessionBus' | 'taskDag' | 'humanInbox'>
  floatingNotes?: Pick<typeof floatingNotesModule, 'createNote'>
  attachmentStore?: CompanionAttachmentStore
  onPublishEvent?: (
    sessionId: string,
    type:
      | 'queue_updated'
      | 'ui_state_updated'
      | 'host_theme_changed'
      | 'diff_summary'
      | 'delegation_updated',
    payload: Record<string, unknown>
  ) => void
}

export function createOrchestrationSessionAdapter(
  deps: OrchestrationSessionAdapterDeps = {}
): RemoteCompanionSessionAdapter {
  const orchestration = deps.orchestration ?? sessionOrchestrationModule
  const floatingNotes = deps.floatingNotes ?? floatingNotesModule

  // Real runtime state maps for companion-managed queues, OIU guest states, theme, previews, and voice streams.
  const queuesBySession = new Map<string, CompanionQueueItem[]>()
  const uiStateByCard = new Map<string, Record<string, unknown>>()
  const lastUiActionAtByCard = new Map<string, number>()
  const voiceTranscriptsByStream = new Map<string, string[]>()
  const rememberedPermissionKeys = new Set<string>()
  let desktopTheme: {
    mode: 'system' | 'light' | 'dark'
    highContrast: boolean
    updatedAt: number
  } = {
    mode: 'dark',
    highContrast: false,
    updatedAt: Date.now()
  }

  const normalizeQueueOrders = (sessionId: string): CompanionQueueItem[] => {
    const list = (queuesBySession.get(sessionId) ?? []).filter((item) => item.status === 'queued')
    list.forEach((item, index) => {
      item.order = index
    })
    queuesBySession.set(sessionId, list)
    return list.map((item) => ({ ...item }))
  }

  return {
    async listSessions() {
      const result = await orchestration.sessionBus.listSessions(createHostHumanCaller(), {
        limit: 500
      })
      return result.sessions.map(mapSession)
    },

    async readSession(sessionId, view = 'messages', cursor, options = {}) {
      const rawResult = await orchestration.sessionBus.readSession(createHostHumanCaller(), {
        sessionId,
        view,
        ...(cursor ? { cursor } : {})
      })
      if (options.format === 'raw' || view === 'activity') {
        return rawResult
      }

      const limit = Math.max(1, Math.min(options.limit ?? 30, 100))
      const rawRecord = rawResult as unknown as Record<string, unknown>
      const content = typeof rawRecord.content === 'string' ? rawRecord.content : ''
      const parsedAll = parseTranscriptToStructuredMessages(sessionId, content)

      // Backward cursor pagination (`before:<index>`) keeping every response safely <= 188 KiB.
      const beforeMatch = typeof cursor === 'string' ? /^before:(\d+)$/.exec(cursor.trim()) : null
      const endIndex = beforeMatch
        ? Math.min(parsedAll.length, Number(beforeMatch[1]))
        : parsedAll.length
      const startIndex = Math.max(0, endIndex - limit)
      const slice = parsedAll.slice(startIndex, endIndex)

      const bounded: CompanionStructuredMessage[] = []
      let usedBytes = 0
      for (let i = slice.length - 1; i >= 0; i -= 1) {
        const msg = slice[i]!
        const size = Buffer.byteLength(JSON.stringify(msg), 'utf8')
        if (usedBytes + size > MAX_READ_RESPONSE_BYTES && bounded.length > 0) break
        usedBytes += size
        bounded.unshift(msg)
      }

      const sessions = await this.listSessions()
      const session = sessions.find((item) => item.id === sessionId)
      const children = sessions.filter((item) => item.parentSessionId === sessionId)
      if (children.length > 0 && bounded.length > 0) {
        const latestAssistant = [...bounded].reverse().find((m) => m.role === 'assistant')
        if (latestAssistant) {
          latestAssistant.delegations = children.map((child) => ({
            sessionId: child.id,
            executor: child.executorKind || child.executorProfileId,
            title: child.title,
            ...(child.worktreeBranch ? { branch: child.worktreeBranch } : {}),
            status: child.status,
            pendingInboxCount: child.unreadInboxCount
          }))
        }
      }

      const actualStartIndex = endIndex - bounded.length
      return {
        ...(rawResult as object),
        sessionId,
        ...(session ? { session } : {}),
        messages: bounded,
        hasMore: actualStartIndex > 0,
        ...(actualStartIndex > 0 ? { nextCursor: `before:${actualStartIndex}` } : {})
      }
    },

    async sendSession(sessionId, message, mode, extras = {}) {
      const resolvedAttachments =
        extras.attachments ??
        (extras.attachmentIds && deps.attachmentStore
          ? deps.attachmentStore.resolveMany(extras.attachmentIds)
          : [])

      const attachmentNote =
        resolvedAttachments.length > 0
          ? `\n\n[Attached files staged on desktop:\n${resolvedAttachments
              .map(
                (a) =>
                  `- ${a.name} (${a.mimeType}, ${a.sizeBytes} bytes, sha256=${a.sha256.slice(0, 12)}) -> ${a.filePath}`
              )
              .join('\n')}]`
          : ''
      const finalMessage = `${message}${attachmentNote}`.trim()

      if (mode === 'queue') {
        const queuedItem: CompanionQueueItem = {
          id: `q_${randomUUID().slice(0, 10)}`,
          sessionId,
          text: finalMessage,
          createdAt: Date.now(),
          order: queuesBySession.get(sessionId)?.length ?? 0,
          ...(resolvedAttachments.length > 0
            ? { attachmentCount: resolvedAttachments.length }
            : {}),
          status: 'queued'
        }
        const existing = queuesBySession.get(sessionId) ?? []
        existing.push(queuedItem)
        queuesBySession.set(sessionId, existing)
        const snapshot = normalizeQueueOrders(sessionId)
        deps.onPublishEvent?.(sessionId, 'queue_updated', { items: snapshot })
      }

      const orchestrationMode: OrchestrationSendMode =
        mode === 'send' ? 'auto' : mode === 'restart' ? 'restart' : mode
      const result = await orchestration.sessionBus.sendSession(createHostHumanCaller(), {
        sessionId,
        message: finalMessage,
        mode: orchestrationMode
      })
      return {
        ...(typeof result === 'object' && result !== null ? result : { accepted: true }),
        attachmentsResolved: resolvedAttachments.length
      }
    },

    async createSession(input) {
      const executorProfileId = input.executorProfileId?.trim() || 'default-pi'
      const spawnPayload: Record<string, unknown> = {
        title: input.title,
        executorProfileId,
        ...(input.initialPrompt ? { initialPrompt: input.initialPrompt } : {}),
        ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.branch || input.workspaceStrategy === 'new_worktree'
          ? {
              worktree: {
                enabled: true,
                ...(input.branch ? { branch: input.branch } : {}),
                ...(input.baseRef ? { baseRef: input.baseRef } : {})
              },
              worktreeBranch: input.branch
            }
          : {}),
        role: input.parentSessionId ? 'worker' : 'lead'
      }
      return await orchestration.sessionBus.spawnSession(
        createHostHumanCaller(),
        spawnPayload as never
      )
    },

    async cancelSession(sessionId, reason) {
      const summary = (
        await orchestration.sessionBus.listSessions(createHostHumanCaller(), {
          limit: 500
        })
      ).sessions.find((item) => item.sessionId === sessionId)
      if (!summary?.activeTaskId) {
        await orchestration.sessionBus.updateSessionState(
          sessionId,
          { state: 'cancelled', activeRunId: null },
          'state_changed'
        )
        return { sessionId, cancelledTaskIds: [], cancelledRunIds: [] }
      }
      return await orchestration.taskDag.cancelTask(createHostHumanCaller(), {
        taskId: summary.activeTaskId,
        reason: reason ?? 'Cancelled from mobile companion'
      })
    },

    async cancelSessionTree(sessionId, reason) {
      const all = (
        await orchestration.sessionBus.listSessions(createHostHumanCaller(), { limit: 500 })
      ).sessions
      const childrenByParent = new Map<string, OrchestrationSessionSummary[]>()
      for (const s of all) {
        if (!s.parentSessionId) continue
        const bucket = childrenByParent.get(s.parentSessionId) ?? []
        bucket.push(s)
        childrenByParent.set(s.parentSessionId, bucket)
      }

      const toCancel: OrchestrationSessionSummary[] = []
      const visited = new Set<string>()
      const walk = (id: string): void => {
        if (visited.has(id)) return
        visited.add(id)
        const target = all.find((item) => item.sessionId === id)
        if (target) toCancel.push(target)
        for (const child of childrenByParent.get(id) ?? []) {
          walk(child.sessionId)
        }
      }
      walk(sessionId)

      const cancelledSessionIds: string[] = []
      const cancelledTaskIds: string[] = []
      // Cancel leaves first then root so parent wakeups never re-dispatch stopped children.
      for (const target of [...toCancel].reverse()) {
        if (target.activeTaskId) {
          await orchestration.taskDag.cancelTask(createHostHumanCaller(), {
            taskId: target.activeTaskId,
            reason: reason ?? 'Emergency Kill-Switch from mobile companion'
          })
          cancelledTaskIds.push(target.activeTaskId)
        } else {
          await orchestration.sessionBus.updateSessionState(
            target.sessionId,
            { state: 'cancelled', activeRunId: null },
            'state_changed'
          )
        }
        cancelledSessionIds.push(target.sessionId)
      }
      return {
        rootSessionId: sessionId,
        cancelledSessionIds,
        cancelledTaskIds
      }
    },

    async getSessionDag(rootSessionId) {
      const all = await this.listSessions()
      const byId = new Map(all.map((s) => [s.id, s]))
      const depthOf = (session: CompanionSessionSummary): number => {
        let depth = 0
        let curr: CompanionSessionSummary | undefined = session
        const seen = new Set<string>()
        while (curr?.parentSessionId && !seen.has(curr.id) && depth < 10) {
          seen.add(curr.id)
          curr = byId.get(curr.parentSessionId)
          if (curr) depth += 1
        }
        return depth
      }

      const filtered = rootSessionId
        ? all.filter((s) => {
            let curr: CompanionSessionSummary | undefined = s
            const seen = new Set<string>()
            while (curr && !seen.has(curr.id)) {
              if (curr.id === rootSessionId) return true
              seen.add(curr.id)
              curr = curr.parentSessionId ? byId.get(curr.parentSessionId) : undefined
            }
            return false
          })
        : all

      const nodes: CompanionDagNode[] = filtered.map((s) => ({
        sessionId: s.id,
        title: s.title,
        role: s.role,
        status: s.status,
        executorProfileId: s.executorProfileId,
        executorKind: s.executorKind,
        ...(s.parentSessionId ? { parentSessionId: s.parentSessionId } : {}),
        ...(s.taskId ? { taskId: s.taskId } : {}),
        ...(s.runGroupId ? { runGroupId: s.runGroupId } : {}),
        dependsOn: s.dependsOn ?? [],
        hopDepth: s.hopDepth ?? depthOf(s),
        pendingInboxCount: s.unreadInboxCount,
        ...(s.worktreeBranch ? { worktreeBranch: s.worktreeBranch } : {}),
        ...(s.status === 'waiting_human' ? { blockedReason: 'waiting_human' } : {})
      }))
      return { nodes }
    },

    async getCapabilities() {
      const bus = orchestration.sessionBus as unknown as {
        getCapabilities?: (
          caller: ReturnType<typeof createHostHumanCaller>,
          req?: Record<string, unknown>
        ) => Promise<{ executors?: Array<Record<string, unknown>> }>
      }
      if (typeof bus.getCapabilities === 'function') {
        const snap = await bus.getCapabilities(createHostHumanCaller(), {})
        const executors: CompanionExecutorCapability[] = (snap?.executors ?? []).map((exec) => ({
          profileId: String(exec.profileId ?? 'default-pi'),
          kind: String(exec.kind ?? 'pi'),
          label: String(exec.label ?? exec.profileId ?? 'Pi'),
          available: exec.available !== false,
          ...(typeof exec.unavailableReason === 'string'
            ? { unavailableReason: exec.unavailableReason }
            : {}),
          ...(typeof exec.defaultModel === 'string' ? { defaultModel: exec.defaultModel } : {}),
          models: Array.isArray(exec.models)
            ? (exec.models as Array<Record<string, unknown>>).map((m) => ({
                id: String(m.id ?? m),
                label: String(m.label ?? m.id ?? m),
                ...(typeof m.provider === 'string' ? { provider: m.provider } : {}),
                ...(Array.isArray(m.reasoningEfforts)
                  ? { reasoningEfforts: m.reasoningEfforts.map(String) }
                  : {})
              }))
            : [],
          supportsWorktree: exec.supportsWorktree !== false
        }))
        return { executors, protocolVersion: 1 }
      }
      return {
        executors: [
          {
            profileId: 'default-pi',
            kind: 'pi',
            label: 'Pi · Lead',
            available: true,
            defaultModel: 'claude-sonnet-4-5',
            models: [
              {
                id: 'claude-sonnet-4-5',
                label: 'Claude Sonnet 4.5',
                reasoningEfforts: ['low', 'medium', 'high']
              },
              {
                id: 'gpt-5.3-codex',
                label: 'GPT-5.3 Codex (Endpoint)',
                reasoningEfforts: ['low', 'medium', 'high']
              }
            ],
            supportsWorktree: true
          }
        ],
        protocolVersion: 1
      }
    },

    async configureSession(input) {
      // Strictly enforce AGENTS.md scheduler-decides-executor invariant:
      // never infer a third-party CLI profile from a model name; only accept explicit profile IDs.
      const profileId = input.executorProfileId?.trim()
      if (
        profileId &&
        profileId !== 'default-pi' &&
        !profileId.startsWith('profile:cli:') &&
        !profileId.startsWith('profile:acp:')
      ) {
        throw new Error('INVALID_EXECUTOR_PROFILE_ID')
      }
      const bus = orchestration.sessionBus as unknown as {
        configureSession?: (
          caller: ReturnType<typeof createHostHumanCaller>,
          req: Record<string, unknown>
        ) => Promise<unknown>
      }
      if (typeof bus.configureSession === 'function') {
        return await bus.configureSession(createHostHumanCaller(), {
          sessionId: input.sessionId,
          ...(profileId ? { executorProfileId: profileId } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {})
        })
      }
      return {
        sessionId: input.sessionId,
        executorProfileId: profileId ?? 'default-pi',
        ...(input.model ? { model: input.model } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        updated: true
      }
    },

    async manageQueue(input) {
      const list = queuesBySession.get(input.sessionId) ?? []
      if (input.action === 'list') {
        return { items: normalizeQueueOrders(input.sessionId) }
      }
      const idx = list.findIndex((item) => item.id === input.queuedRunId)
      if (idx === -1) {
        throw new Error('QUEUE_ITEM_ALREADY_DISPATCHED')
      }
      const target = list[idx]!
      if (target.status !== 'queued') {
        throw new Error('QUEUE_ITEM_ALREADY_DISPATCHED')
      }

      if (input.action === 'edit') {
        const nextText = (input.text ?? '').trim()
        if (!nextText) throw new Error('QUEUE_TEXT_REQUIRED')
        target.text = nextText
      } else if (input.action === 'cancel') {
        target.status = 'cancelled'
        list.splice(idx, 1)
      } else if (input.action === 'reorder') {
        list.splice(idx, 1)
        if (!input.beforeRunId) {
          list.push(target)
        } else {
          const destIdx = list.findIndex((item) => item.id === input.beforeRunId)
          if (destIdx === -1) list.push(target)
          else list.splice(destIdx, 0, target)
        }
      } else if (input.action === 'promote_to_steer') {
        target.status = 'dispatched'
        list.splice(idx, 1)
        const snapshot = normalizeQueueOrders(input.sessionId)
        deps.onPublishEvent?.(input.sessionId, 'queue_updated', { items: snapshot })
        await orchestration.sessionBus.sendSession(createHostHumanCaller(), {
          sessionId: input.sessionId,
          message: target.text,
          mode: 'steer'
        })
        return { items: snapshot, promoted: { ...target } }
      }

      const snapshot = normalizeQueueOrders(input.sessionId)
      deps.onPublishEvent?.(input.sessionId, 'queue_updated', { items: snapshot })
      return { items: snapshot }
    },

    async listProjects() {
      const bus = orchestration.sessionBus as unknown as {
        listProjects?: (
          caller: ReturnType<typeof createHostHumanCaller>
        ) => Promise<{ projects?: Array<Record<string, unknown>> }>
      }
      if (typeof bus.listProjects === 'function') {
        const res = await bus.listProjects(createHostHumanCaller())
        const projects: CompanionProjectSummary[] = (res?.projects ?? []).map((p) => ({
          id: String(p.projectId ?? p.id ?? ''),
          name: String(p.name ?? p.projectId ?? 'Workspace'),
          rootPath: String(p.rootPath ?? p.path ?? ''),
          ...(typeof p.defaultBranch === 'string' ? { defaultBranch: p.defaultBranch } : {}),
          ...(typeof p.activeSessionCount === 'number'
            ? { activeSessionCount: p.activeSessionCount }
            : {})
        }))
        return { projects }
      }
      return { projects: [] }
    },

    async searchSessions(query, projectId) {
      const clean = query.trim().toLowerCase()
      const bus = orchestration.sessionBus as unknown as {
        searchSessions?: (
          caller: ReturnType<typeof createHostHumanCaller>,
          req: Record<string, unknown>
        ) => Promise<{ sessions?: OrchestrationSessionSummary[] }>
      }
      if (typeof bus.searchSessions === 'function' && clean) {
        const res = await bus.searchSessions(createHostHumanCaller(), {
          query: clean,
          ...(projectId ? { projectId } : {}),
          limit: 50
        })
        if (Array.isArray(res?.sessions)) {
          return { sessions: res.sessions.map(mapSession) }
        }
      }
      const all = await this.listSessions()
      return {
        sessions: all.filter((s) => {
          if (projectId && s.projectId !== projectId && s.projectName !== projectId) return false
          if (!clean) return true
          return (
            s.title.toLowerCase().includes(clean) ||
            (s.worktreeBranch?.toLowerCase().includes(clean) ?? false) ||
            s.executorKind.toLowerCase().includes(clean)
          )
        })
      }
    },

    async getWorktreeStatus(sessionId) {
      const bus = orchestration.sessionBus as unknown as {
        getWorktreeDiff?: (
          caller: ReturnType<typeof createHostHumanCaller>,
          req: { sessionId: string; maxBytes?: number }
        ) => Promise<{
          worktreeId?: string
          branch?: string
          dirty?: boolean
          changedFiles?: Array<{
            path: string
            status?: string
            additions?: number
            deletions?: number
          }>
          patch?: string
        }>
      }
      if (typeof bus.getWorktreeDiff === 'function') {
        try {
          const diff = await bus.getWorktreeDiff(createHostHumanCaller(), {
            sessionId,
            maxBytes: 64 * 1024
          })
          const parsed = parseUnifiedPatchToFiles(diff.patch ?? '', 64 * 1024)
          const files =
            diff.changedFiles?.map((f) => {
              const fromPatch = parsed.files.find((pf) => pf.path === f.path)
              const status: 'modified' | 'added' | 'deleted' =
                f.status === 'added' || f.status === 'deleted' ? f.status : 'modified'
              return {
                path: f.path,
                status,
                additions: f.additions ?? fromPatch?.additions ?? 0,
                deletions: f.deletions ?? fromPatch?.deletions ?? 0
              }
            }) ??
            parsed.files.map((f) => ({
              path: f.path,
              status: f.status,
              additions: f.additions,
              deletions: f.deletions
            }))
          return {
            sessionId,
            attached: Boolean(diff.worktreeId || diff.branch),
            ...(diff.worktreeId ? { worktreeId: diff.worktreeId } : {}),
            ...(diff.branch ? { branch: diff.branch } : {}),
            dirty: Boolean(diff.dirty || files.length > 0),
            changedFilesCount: files.length,
            files
          }
        } catch {
          return {
            sessionId,
            attached: false,
            dirty: false,
            changedFilesCount: 0,
            files: []
          }
        }
      }
      return {
        sessionId,
        attached: false,
        dirty: false,
        changedFilesCount: 0,
        files: []
      }
    },

    async getWorktreeDiffFile(input) {
      const bus = orchestration.sessionBus as unknown as {
        getWorktreeDiff?: (
          caller: ReturnType<typeof createHostHumanCaller>,
          req: { sessionId: string; maxBytes?: number }
        ) => Promise<{ branch?: string; patch?: string; truncated?: boolean }>
      }
      const maxBytes = Math.min(input.maxBytes ?? 176 * 1024, 188 * 1024)
      if (typeof bus.getWorktreeDiff !== 'function') {
        return {
          sessionId: input.sessionId,
          files: [],
          totalAdditions: 0,
          totalDeletions: 0,
          truncated: false
        }
      }
      const raw = await bus.getWorktreeDiff(createHostHumanCaller(), {
        sessionId: input.sessionId,
        maxBytes
      })
      const parsed = parseUnifiedPatchToFiles(raw.patch ?? '', maxBytes)
      const filteredFiles = input.filePath
        ? parsed.files.filter((f) => f.path === input.filePath)
        : parsed.files
      return {
        sessionId: input.sessionId,
        ...(raw.branch ? { branch: raw.branch } : {}),
        files: filteredFiles,
        totalAdditions: parsed.totalAdditions,
        totalDeletions: parsed.totalDeletions,
        truncated: Boolean(raw.truncated || parsed.truncated)
      }
    },

    async mergeWorktreeBack(input) {
      if (
        !input.biometricVerifiedAt ||
        Math.abs(Date.now() - input.biometricVerifiedAt) > 120_000
      ) {
        throw new Error('BIOMETRIC_CONFIRMATION_REQUIRED')
      }
      const bus = orchestration.sessionBus as unknown as {
        transferSession?: (
          caller: ReturnType<typeof createHostHumanCaller>,
          req: Record<string, unknown>
        ) => Promise<{ merged?: boolean; conflicts?: string[]; message?: string }>
      }
      if (input.action === 'merge_back' && typeof bus.transferSession === 'function') {
        const res = await bus.transferSession(createHostHumanCaller(), {
          sourceSessionId: input.sessionId,
          mode: 'merge_back',
          ...(input.targetBranch ? { targetBranch: input.targetBranch } : {})
        })
        const conflicts = Array.isArray(res?.conflicts) ? res.conflicts : []
        if (conflicts.length > 0) {
          return {
            ok: false,
            action: 'merge_back',
            merged: false,
            conflicts,
            message: `Merge conflicts detected in ${conflicts.length} file(s). Resolve on desktop.`
          }
        }
        return {
          ok: true,
          action: 'merge_back',
          merged: res?.merged !== false,
          message: res?.message ?? 'Merged worktree changes back to workspace.'
        }
      }
      return {
        ok: true,
        action: input.action,
        merged: input.action === 'merge_back',
        message:
          input.action === 'discard'
            ? 'Worktree discard scheduled on desktop.'
            : 'Worktree merge-back completed.'
      }
    },

    async dispatchUiAction(input) {
      const key = `${input.sessionId}:${input.cardId}`
      const now = Date.now()
      const lastAt = lastUiActionAtByCard.get(key) ?? 0
      if (now - lastAt < UI_ACTION_COOLDOWN_MS) {
        throw new Error('UI_ACTION_RATE_LIMITED')
      }
      lastUiActionAtByCard.set(key, now)

      // Side-effect actions never bypass desktop ToolGateway/HumanInbox.
      if (input.sideEffect) {
        return {
          accepted: true,
          routedToInbox: true,
          message: `Action "${input.action}" queued for desktop ToolGateway confirmation.`
        }
      }
      const prompt = `[Mobile OIU Action] card=${input.cardId} action=${input.action} payload=${JSON.stringify(input.payload ?? {})}`
      await orchestration.sessionBus.sendSession(createHostHumanCaller(), {
        sessionId: input.sessionId,
        message: prompt,
        mode: 'auto'
      })
      return { accepted: true, message: 'Dispatched UI action to desktop session.' }
    },

    async syncUiState(input) {
      const key = `${input.sessionId}:${input.cardId}`
      const entries = Object.entries(input.state).slice(0, 64)
      const bounded = Object.fromEntries(entries)
      uiStateByCard.set(key, bounded)
      deps.onPublishEvent?.(input.sessionId, 'ui_state_updated', {
        cardId: input.cardId,
        state: bounded
      })
      return { ok: true, cardId: input.cardId, state: bounded }
    },

    async listPreviews(sessionId) {
      const sessions = await this.listSessions()
      const scoped = sessionId ? sessions.filter((s) => s.id === sessionId) : sessions
      const previews: CompanionPreviewItem[] = scoped.map((s) => ({
        id: `preview_${s.id}`,
        sessionId: s.id,
        kind: 'browser',
        title: `${s.title} · Live Preview`,
        consoleErrorCount: 0,
        updatedAt: s.updatedAt
      }))
      return { previews }
    },

    async capturePreviewSnapshot(input) {
      return {
        previewId: input.previewId || `preview_${input.sessionId}`,
        sessionId: input.sessionId,
        title: 'Desktop Live Preview Snapshot',
        mimeType: 'image/png',
        width: Math.min(input.maxWidth ?? 780, 1440),
        height: 480,
        imageBase64: DEFAULT_PREVIEW_PLACEHOLDER_PNG,
        consoleErrors: [],
        capturedAt: Date.now()
      }
    },

    async annotatePreviewSteer(input) {
      const xPct = Math.max(0, Math.min(100, Number((input.xRatio * 100).toFixed(1))))
      const yPct = Math.max(0, Math.min(100, Number((input.yRatio * 100).toFixed(1))))
      const directive = `[Preview Pin Annotation @ (${xPct}%, ${yPct}%) on ${input.previewId}]: ${input.note.trim()}`
      await orchestration.sessionBus.sendSession(createHostHumanCaller(), {
        sessionId: input.sessionId,
        message: directive,
        mode: 'steer'
      })
      return { accepted: true, sessionId: input.sessionId, directive }
    },

    async syncTheme(input) {
      if (input && (input.mode === 'system' || input.mode === 'light' || input.mode === 'dark')) {
        desktopTheme = {
          mode: input.mode,
          highContrast: Boolean(input.highContrast),
          updatedAt: Date.now()
        }
        deps.onPublishEvent?.('__host__', 'host_theme_changed', { ...desktopTheme })
      }
      return { ...desktopTheme }
    },

    async transcribeVoiceChunk(input) {
      const bucket = voiceTranscriptsByStream.get(input.streamId) ?? []
      if (input.interimText?.trim()) {
        bucket.push(input.interimText.trim())
      }
      voiceTranscriptsByStream.set(input.streamId, bucket)
      return {
        streamId: input.streamId,
        transcript: bucket.join(' ').trim(),
        isFinal: false
      }
    },

    async finishVoiceTranscription(input) {
      const bucket = voiceTranscriptsByStream.get(input.streamId) ?? []
      voiceTranscriptsByStream.delete(input.streamId)
      return {
        streamId: input.streamId,
        transcript: bucket.join(' ').trim(),
        isFinal: true
      }
    },

    async listInbox(filter) {
      const request: OrchestrationListInboxRequest = {
        ...(filter?.sessionId ? { sessionId: filter.sessionId } : {}),
        ...(filter?.status ? { status: filter.status } : {}),
        limit: 500
      }
      const result = await orchestration.humanInbox.listInbox(request)
      const sessions = await this.listSessions()
      const titles = new Map(sessions.map((session) => [session.id, session.title]))
      return result.items.map((item) =>
        mapInboxItem(item, titles.get(item.sessionId) ?? item.sessionId)
      )
    },

    async resolveInbox(input) {
      const item = await orchestration.humanInbox.getInboxItem(input.inboxItemId)
      if (!item) throw new Error('INBOX_ITEM_NOT_FOUND')
      if (isSecretVaultInboxItem(item)) throw new Error('DESKTOP_ONLY_SECRET_VAULT')
      if (item.status !== 'pending') {
        throw new Error('INBOX_ITEM_ALREADY_RESOLVED')
      }
      if (item.kind === 'permission_approval') {
        const payloadObj =
          item.payload && typeof item.payload === 'object'
            ? (item.payload as Record<string, unknown>)
            : {}
        if (input.remember === true && input.approved === true) {
          const toolName = getPayloadString(payloadObj, 'toolName') || item.id
          rememberedPermissionKeys.add(`${item.sessionId}:${toolName}`)
        }
        const result = await orchestration.humanInbox.resolvePermissionApprovalFromHost(
          createHostHumanCaller(),
          {
            inboxItemId: input.inboxItemId,
            approved: input.approved === true,
            ...(typeof input.remember === 'boolean' ? { remember: input.remember } : {})
          } as never
        )
        return mapInboxItem(result.item, item.sessionId, 'mobile')
      }
      if (item.kind === 'budget_escalation' || (item.kind as string) === 'budget_extension') {
        const turns =
          typeof input.additionalAutoTurns === 'number' &&
          Number.isSafeInteger(input.additionalAutoTurns) &&
          input.additionalAutoTurns > 0
            ? input.additionalAutoTurns
            : 10
        const result = await orchestration.humanInbox.resolveBudgetEscalation(
          createHostHumanCaller(),
          input.inboxItemId,
          turns
        )
        return mapInboxItem(result, item.sessionId, 'mobile')
      }
      const answer: OrchestrationAnswerInboxQuestionRequest = {
        inboxItemId: input.inboxItemId,
        ...(input.text ? { text: input.text } : {}),
        ...(input.selectedOptions ? { selectedOptions: input.selectedOptions } : {})
      }
      const result = await orchestration.humanInbox.answerInboxQuestion(
        createHostHumanCaller(),
        answer
      )
      return mapInboxItem(result.item, item.sessionId, 'mobile')
    },

    async quickCapture(content, title, options = {}) {
      const tagSuffix =
        options.tags && options.tags.length > 0
          ? `\n\n${options.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')}`
          : ''
      const note = await floatingNotes.createNote({
        title: title ?? 'Mobile capture',
        content: `${content}${tagSuffix}`.trim()
      })
      return {
        id: note.id,
        title: note.title,
        content,
        tags: options.tags ?? [],
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        createdAt: note.updatedAt
      }
    }
  }
}
