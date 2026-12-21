import type {
  AiMessagePart,
  AiReasoningPart,
  AiToolCallPart
} from '@talex-touch/tuffex-ai/ai-elements'
import type {
  IntelligencePartEvent,
  IntelligenceStreamEvent,
  IntelligenceUsageInfo
} from '@talex-touch/utils/types/intelligence'
import type { StoredConversationMessage } from './conversation-store'
import { normalizeReasoningEffortDecision } from '@talex-touch/utils/intelligence/reasoning-effort'
import { sanitizeToolOutputForRuntime } from '../ai/pi-agent-runtime-host'

const PART_TEXT_LIMIT = 8 * 1024
const TRUNCATION_NOTICE = '\n[truncated]'

function boundedPartText(value: string): string {
  if (Buffer.byteLength(value, 'utf8') <= PART_TEXT_LIMIT) return value
  const budget = PART_TEXT_LIMIT - Buffer.byteLength(TRUNCATION_NOTICE, 'utf8')
  let end = 0
  let bytes = 0
  while (end < value.length) {
    const point = value.codePointAt(end)!
    const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
    if (bytes + width > budget) break
    bytes += width
    end += point > 0xffff ? 2 : 1
  }
  return value.slice(0, end) + TRUNCATION_NOTICE
}

function printableToolInput(value: unknown): string {
  const safe = sanitizeToolOutputForRuntime(value)
  return boundedPartText(typeof safe === 'string' ? safe : JSON.stringify(safe ?? null, null, 2))
}

export interface WorkspaceSteerPart {
  type: 'steer'
  id: string
  text: string
  createdAt?: number
}

export interface WorkspaceProviderHandoffMeta {
  fromProfileId?: string
  toProfileId: string
  fromProvider?: string
  toProvider?: string
  fromModel?: string
  toModel?: string
  fromLabel: string
  toLabel: string
  kind: 'cli_switch' | 'provider_switch' | 'cli_recovery'
  mode: 'portable' | 'delta' | 'pi_replay' | 'native'
  summary: string
  syncedFromSeq?: number
  syncedThroughSeq?: number
  unsyncedCount?: number
  promotedFromDeltaOverflow?: boolean
  at: number
}

export interface WorkspaceCliSwitchMeta {
  from: string
  to: string
  fromKind?: string
  toKind?: string
  mode: 'portable' | 'delta' | 'pi_replay' | 'native'
  at: number
}

export type WorkspaceMessagePart = AiMessagePart | WorkspaceSteerPart

export interface WorkspaceMessageAssemblerOptions {
  preserveInitial?: boolean
}

function hydrateInitialParts(
  rawParts: unknown,
  tools: Map<string, AiToolCallPart>
): WorkspaceMessagePart[] | undefined {
  if (!Array.isArray(rawParts) || rawParts.length === 0) return undefined
  const hydrated: WorkspaceMessagePart[] = []
  for (const raw of rawParts) {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) continue
    const part = raw as WorkspaceMessagePart
    if (part.type === 'text') {
      hydrated.push({ ...part, text: typeof part.text === 'string' ? part.text : '' })
    } else if (part.type === 'reasoning') {
      hydrated.push({
        ...part,
        text: typeof part.text === 'string' ? part.text : '',
        done: true
      })
    } else if (part.type === 'tool-call') {
      const cloned: AiToolCallPart = { ...part }
      if (cloned.status === 'running' || cloned.status === 'pending') {
        cloned.status = 'error'
        cloned.error = 'TOOL_EXECUTION_INTERRUPTED'
      }
      if (typeof cloned.id === 'string' && cloned.id.length > 0) {
        tools.set(cloned.id, cloned)
      }
      hydrated.push(cloned)
    } else if (part.type === 'steer') {
      if (typeof part.id === 'string' && typeof part.text === 'string') {
        hydrated.push({
          type: 'steer',
          id: part.id,
          text: part.text,
          ...(typeof part.createdAt === 'number' ? { createdAt: part.createdAt } : {})
        })
      }
    } else {
      hydrated.push({ ...part })
    }
  }
  return hydrated.length > 0 ? hydrated : undefined
}

/** Main's canonical turn projection. Commit/reset follows the existing Home contract. */
export class WorkspaceMessageAssembler {
  private parts: WorkspaceMessagePart[] | undefined
  private readonly tools = new Map<string, AiToolCallPart>()
  private readonly toolStartedAt = new Map<string, number>()
  private readonly approvalSuspendedToolIds = new Set<string>()
  private approvalResumed = false
  private openReasoning: AiReasoningPart | undefined
  private reasoningStartedAt: number | undefined
  private committed = { contentLength: 0, partsLength: 0, textLength: 0 }
  private readonly startedAt = Date.now()
  private firstTokenAt: number | undefined
  private rawDeltas = 0
  private content = ''
  private meta: Record<string, unknown>
  private status: StoredConversationMessage['status'] = 'streaming'
  private compacting = false
  private providerActivity = false
  private readonly hydratedInitial: boolean
  private readonly hydratedContentLength: number
  private newContent = ''

  constructor(
    private readonly initial: StoredConversationMessage,
    turnId: string,
    options?: WorkspaceMessageAssemblerOptions
  ) {
    this.meta = { ...initial.meta, turnId }
    if (options?.preserveInitial) {
      delete this.meta.errorCode
      delete this.meta.errorDetail
      delete this.meta.outcome
      this.content = typeof initial.content === 'string' ? initial.content : ''
      this.parts = hydrateInitialParts(initial.meta?.parts, this.tools)
      this.commit()
    }
    this.hydratedInitial =
      options?.preserveInitial === true &&
      (this.content.length > 0 || (this.parts?.length ?? 0) > 0)
    this.hydratedContentLength = this.hydratedInitial ? this.content.length : 0
  }

  get hasProviderActivity(): boolean {
    return this.providerActivity
  }

  get isCompacting(): boolean {
    return this.compacting
  }

  get text(): string {
    return this.content
  }

  get hasApprovalSuspendedTools(): boolean {
    return this.approvalSuspendedToolIds.size > 0
  }

  /** Turn waterfall telemetry: time-to-first-token and raw (pre-coalescing) delta count. */
  get streamTiming(): { ttftMs: number | undefined; rawDeltas: number } {
    return {
      ttftMs: this.firstTokenAt === undefined ? undefined : this.firstTokenAt - this.startedAt,
      rawDeltas: this.rawDeltas
    }
  }

  /**
   * Pauses any in-flight tools while the run waits on explicit user approval so their elapsed
   * timers stop spinning as if execution were still active.
   */
  suspendOpenToolsForApproval(): boolean {
    let changed = false
    this.approvalResumed = false
    for (const [id, tool] of this.tools.entries()) {
      if (tool.status === 'running') {
        tool.status = 'pending'
        this.approvalSuspendedToolIds.add(id)
        changed = true
      } else if (tool.status === 'pending') {
        this.approvalSuspendedToolIds.add(id)
      }
    }
    return changed
  }

  /** Marks that the user approved the pending run and execution is about to resume. */
  markApprovalResumed(): void {
    if (this.approvalSuspendedToolIds.size > 0) {
      this.approvalResumed = true
    }
  }

  private settleSuspendedApprovalTools(keepCallId?: string): boolean {
    if (!this.approvalResumed || this.approvalSuspendedToolIds.size === 0) return false
    let changed = false
    for (const id of Array.from(this.approvalSuspendedToolIds)) {
      if (keepCallId && id === keepCallId) continue
      this.approvalSuspendedToolIds.delete(id)
      const tool = this.tools.get(id)
      if (tool && (tool.status === 'pending' || tool.status === 'running')) {
        tool.status = 'error'
        tool.error = 'TOOL_EXECUTION_INTERRUPTED'
        tool.logs = undefined
        this.toolStartedAt.delete(id)
        changed = true
      }
    }
    if (this.approvalSuspendedToolIds.size === 0) {
      this.approvalResumed = false
    }
    return changed
  }

  private markFirstToken(): void {
    if (!this.firstTokenAt) {
      this.firstTokenAt = Date.now()
      this.meta.ttftMs = this.firstTokenAt - this.startedAt
    }
  }

  private openReasoningSpan(): AiReasoningPart {
    const span: AiReasoningPart = { type: 'reasoning', text: '', done: false }
    this.reasoningStartedAt = Date.now()
    this.openReasoning = span
    this.ensureParts().push(span)
    return span
  }

  private closeReasoning(): void {
    if (!this.openReasoning) return
    this.openReasoning.done = true
    if (this.reasoningStartedAt !== undefined)
      this.openReasoning.durationMs = Date.now() - this.reasoningStartedAt
    this.openReasoning = undefined
    this.reasoningStartedAt = undefined
  }

  delta(delta: string): void {
    if (!delta) return
    this.rawDeltas += 1
    this.settleSuspendedApprovalTools()
    this.closeReasoning()
    this.markFirstToken()
    this.providerActivity = true
    this.content += delta
    this.newContent += delta
    if (this.parts) {
      const tail = this.parts[this.parts.length - 1]
      if (tail?.type === 'text') tail.text += delta
      else this.parts.push({ type: 'text', text: delta })
    }
  }

  recordUsage(usage: IntelligenceUsageInfo): void {
    for (const key of [
      'promptTokens',
      'completionTokens',
      'totalTokens',
      'cacheReadTokens'
    ] as const) {
      const value = usage[key]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) this.meta[key] = value
    }
    this.meta.usageSource = 'provider'
    this.providerActivity = true
  }

  getProviderHandoff(): WorkspaceProviderHandoffMeta | undefined {
    const raw = this.meta.providerHandoff
    return raw && typeof raw === 'object' ? (raw as WorkspaceProviderHandoffMeta) : undefined
  }

  /**
   * Attaches local-only timeline switch/handoff boundary metadata (`providerHandoff` and optional
   * `cliSwitch`) to the assistant message so UI and replays render `Switched from X -> Y` without
   * polluting cloud sync snapshots.
   */
  setProviderHandoff(
    handoff: WorkspaceProviderHandoffMeta,
    cliSwitch?: WorkspaceCliSwitchMeta
  ): void {
    this.meta.providerHandoff = { ...handoff }
    if (cliSwitch) {
      this.meta.cliSwitch = { ...cliSwitch }
    } else {
      delete this.meta.cliSwitch
    }
  }

  applyStream(event: IntelligenceStreamEvent<string>): void {
    if (event.provider) this.meta.provider = event.provider
    if (event.model) this.meta.model = event.model
    if (event.traceId) this.meta.traceId = event.traceId
    const reasoning = normalizeReasoningEffortDecision(event.reasoningEffort)
    if (reasoning) {
      this.meta.reasoningRequested = reasoning.requested
      this.meta.reasoningStatus = reasoning.status
      if (reasoning.applied) this.meta.reasoningApplied = reasoning.applied
      else delete this.meta.reasoningApplied
    }
    // Only `usage` is emitted at the raw-provider report boundary. `end` can contain
    // the SDK's empty fallback counters and is not evidence that a provider reported them.
    if (event.type === 'usage' && event.usage) this.recordUsage(event.usage)
    if (event.type === 'delta' && event.delta) this.delta(event.delta)
    if (event.type === 'part' && event.partEvent) this.part(event.partEvent)
  }

  private ensureParts(): WorkspaceMessagePart[] {
    if (!this.parts) {
      this.parts = this.content ? [{ type: 'text', text: this.content }] : []
      this.committed.partsLength = this.committed.contentLength > 0 ? 1 : 0
      this.committed.textLength = this.committed.contentLength
    }
    return this.parts
  }

  private commit(): void {
    const tail = this.parts?.[this.parts.length - 1]
    this.committed = {
      contentLength: this.content.length,
      partsLength: this.parts?.length ?? 0,
      textLength: tail?.type === 'text' ? tail.text.length : 0
    }
  }

  private resetToCommit(): void {
    this.content = this.content.slice(0, this.committed.contentLength)
    this.newContent = this.content.slice(this.hydratedContentLength)
    if (this.parts) {
      this.parts.length = this.committed.partsLength
      const tail = this.parts[this.parts.length - 1]
      if (tail?.type === 'text') tail.text = tail.text.slice(0, this.committed.textLength)
      this.tools.clear()
      for (const part of this.parts) if (part.type === 'tool-call') this.tools.set(part.id, part)
    }
    this.openReasoning = undefined
    this.reasoningStartedAt = undefined
  }

  part(event: IntelligencePartEvent): void {
    if (event.kind === 'message-commit') {
      this.commit()
      return
    }
    if (event.kind === 'text-reset') {
      this.resetToCommit()
      return
    }
    if (event.kind === 'compaction-start') {
      this.compacting = true
      this.meta.compactions =
        (typeof this.meta.compactions === 'number' ? this.meta.compactions : 0) + 1
      return
    }
    if (event.kind === 'compaction-end') {
      this.compacting = false
      return
    }
    this.providerActivity = true
    if (!event.kind.startsWith('reasoning')) this.closeReasoning()
    switch (event.kind) {
      case 'reasoning-start': {
        this.settleSuspendedApprovalTools()
        if (this.openReasoning && !this.openReasoning.done) return
        this.openReasoningSpan()
        return
      }
      case 'reasoning-delta': {
        this.rawDeltas += 1
        this.settleSuspendedApprovalTools()
        this.markFirstToken()
        const span = this.openReasoning ?? this.openReasoningSpan()
        span.text += event.delta
        return
      }
      case 'reasoning-end':
        if (this.openReasoning) {
          this.openReasoning.done = true
          this.openReasoning.durationMs =
            event.durationMs ??
            (this.reasoningStartedAt === undefined
              ? undefined
              : Date.now() - this.reasoningStartedAt)
        }
        this.openReasoning = undefined
        this.reasoningStartedAt = undefined
        return
      case 'tool-start': {
        this.markFirstToken()
        this.settleSuspendedApprovalTools(event.callId)
        const existing = this.tools.get(event.callId)
        if (existing) {
          if (this.approvalSuspendedToolIds.delete(event.callId)) {
            if (this.approvalSuspendedToolIds.size === 0) {
              this.approvalResumed = false
            }
            if (existing.status === 'pending') {
              existing.status = 'running'
              existing.error = undefined
              this.toolStartedAt.set(event.callId, Date.now())
            }
          }
          return
        }
        const tool: AiToolCallPart = {
          type: 'tool-call',
          id: event.callId,
          name: event.name,
          status: 'running'
        }
        this.tools.set(event.callId, tool)
        this.toolStartedAt.set(event.callId, Date.now())
        this.ensureParts().push(tool)
        return
      }
      case 'tool-input-delta': {
        const tool = this.tools.get(event.callId)
        if (tool && tool.status === 'running')
          tool.logs = boundedPartText((tool.logs ?? '') + event.delta)
        return
      }
      case 'tool-input-end': {
        const tool = this.tools.get(event.callId)
        if (tool) {
          tool.input = printableToolInput(event.input)
          tool.logs = undefined
        }
        return
      }
      case 'tool-output-delta': {
        const tool = this.tools.get(event.callId)
        if (tool && (tool.status === 'running' || tool.status === 'pending')) {
          const next =
            event.output !== undefined ? event.output : `${tool.logs ?? ''}${event.delta ?? ''}`
          tool.logs = next ? boundedPartText(next) : undefined
        }
        return
      }
      case 'tool-result': {
        this.approvalSuspendedToolIds.delete(event.callId)
        if (this.approvalSuspendedToolIds.size === 0) {
          this.approvalResumed = false
        }
        let tool = this.tools.get(event.callId)
        if (!tool) {
          tool = { type: 'tool-call', id: event.callId, name: event.name, status: 'pending' }
          this.tools.set(event.callId, tool)
          this.ensureParts().push(tool)
        }
        tool.status = event.isError ? 'error' : 'done'
        tool.logs = undefined
        const startedAt = this.toolStartedAt.get(event.callId)
        if (startedAt !== undefined) {
          tool.durationMs = Date.now() - startedAt
          this.toolStartedAt.delete(event.callId)
        }
        const output = sanitizeToolOutputForRuntime(event.output)
        const text = boundedPartText(
          typeof output === 'string' ? output : JSON.stringify(output ?? null)
        )
        if (event.isError) {
          tool.error = text
          tool.output = undefined
        } else {
          tool.output = text
          tool.error = undefined
        }
        return
      }
      case 'steer-injected': {
        this.closeReasoning()
        const parts = this.ensureParts()
        if (parts.some((part) => part.type === 'steer' && part.id === event.steerId)) return
        parts.push({
          type: 'steer',
          id: event.steerId,
          text: event.text,
          ...(event.createdAt !== undefined ? { createdAt: event.createdAt } : {})
        })
        this.commit()
        return
      }
    }
  }

  complete(text?: string): void {
    // An agent run reports only its last assistant message, which the stream has already
    // assembled as the tail of everything it said. Replacing the content with it would erase the
    // earlier messages (and their text parts) around the tool calls.
    const trimmedInput = typeof text === 'string' ? text.trim() : ''
    const alreadyStreamed =
      typeof text === 'string' &&
      (this.hydratedInitial
        ? trimmedInput.length > 0 &&
          this.newContent.trim().length > 0 &&
          (this.newContent.trimEnd().endsWith(trimmedInput) || this.content.trim() === trimmedInput)
        : this.content.trimEnd().endsWith(trimmedInput))
    if (
      typeof text === 'string' &&
      (!this.hydratedInitial || trimmedInput.length > 0) &&
      text !== this.content &&
      !alreadyStreamed
    ) {
      // Invocation fallback can supply the whole answer, whereas streams already
      // assembled it. Do not append an entire final answer to its own deltas.
      if (!this.content) this.delta(text)
      else if (text.startsWith(this.content)) this.delta(text.slice(this.content.length))
      else {
        const committedPrefix = this.content.slice(0, this.committed.contentLength)
        if (text.startsWith(committedPrefix)) {
          // A whole final answer replaces provisional text, not completed tools.
          this.content = committedPrefix
          this.newContent = this.content.slice(this.hydratedContentLength)
          if (this.parts) {
            const tail = this.parts[this.committed.partsLength - 1]
            this.parts = this.parts.filter(
              (part, index) => index < this.committed.partsLength || part.type !== 'text'
            )
            if (tail?.type === 'text') tail.text = tail.text.slice(0, this.committed.textLength)
          }
          this.delta(text.slice(committedPrefix.length))
        } else if (this.hydratedInitial) {
          // Continuation-only completion after recovery hydration must never wipe pre-crash text.
          this.content = committedPrefix
          this.newContent = this.content.slice(this.hydratedContentLength)
          if (this.parts) {
            const tail = this.parts[this.committed.partsLength - 1]
            this.parts = this.parts.filter(
              (part, index) => index < this.committed.partsLength || part.type !== 'text'
            )
            if (tail?.type === 'text') tail.text = tail.text.slice(0, this.committed.textLength)
          }
          const needsSep = this.content.length > 0 && !/\s$/.test(this.content) && !/^\s/.test(text)
          this.delta((needsSep ? '\n\n' : '') + text)
        } else {
          this.content = text
          this.newContent = text
          if (this.parts) {
            this.parts = this.parts.filter((part) => part.type !== 'text')
            this.parts.push({ type: 'text', text })
          }
        }
      }
    }
    const effectiveContent = this.hydratedInitial ? this.newContent : this.content
    if (!effectiveContent.trim()) {
      this.fail('CONVERSATION_EMPTY_RESPONSE')
      return
    }
    this.status = 'complete'
    this.meta.outcome = 'completed'
    this.closeOpenParts()
  }

  fail(
    code: string,
    outcome: 'failed' | 'cancelled' | 'interrupted' = 'failed',
    detail?: string
  ): void {
    this.status = 'failed'
    this.meta.errorCode = code
    this.meta.outcome = outcome
    if (detail) this.meta.errorDetail = detail
    this.closeOpenParts()
  }

  private closeOpenParts(): void {
    this.compacting = false
    this.meta.latencyMs = Date.now() - this.startedAt
    if (this.openReasoning) this.openReasoning.done = true
    this.openReasoning = undefined
    for (const tool of this.tools.values()) {
      if (tool.status === 'running' || tool.status === 'pending') {
        tool.status = 'error'
        tool.error = 'TOOL_EXECUTION_INTERRUPTED'
      }
    }
  }

  snapshot(): StoredConversationMessage {
    const parts = this.parts?.map((part) =>
      part.type === 'text'
        ? { ...part }
        : part.type === 'reasoning'
          ? { ...part, text: boundedPartText(part.text) }
          : part.type === 'tool-call' && part.logs !== undefined
            ? { ...part, logs: printableToolInput(part.logs) }
            : { ...part }
    )
    return {
      ...this.initial,
      content: this.content,
      status: this.status,
      meta: { ...this.meta, ...(parts ? { parts } : {}) }
    }
  }
}
