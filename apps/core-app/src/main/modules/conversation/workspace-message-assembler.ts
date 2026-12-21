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
import {
  SANDBOX_UI_MAX_SOURCE_CHARS,
  SANDBOX_UI_RESULT_PREFIX
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { normalizeReasoningEffortDecision } from '@talex-touch/utils/intelligence/reasoning-effort'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { sanitizeToolOutputForRuntime } from '../ai/pi-agent-runtime-host'
import { redactOrchestrationText } from '../session-orchestration/errors'
import { StreamSecretRedactor } from '../secret-vault/redactor'

const PART_TEXT_LIMIT = 8 * 1024
/** Dedicated persisted/streamed payload budget for UI render tools and envelopes. */
export const UI_PART_TEXT_LIMIT = SANDBOX_UI_MAX_SOURCE_CHARS
const TRUNCATION_NOTICE = '\n[truncated]'
const UI_PAYLOAD_TOO_LARGE_ERROR =
  'UI_PAYLOAD_TOO_LARGE: UI payload exceeded the persisted size budget.'

const UI_RENDER_ENVELOPE_PREFIXES = [
  SANDBOX_UI_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX,
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX
] as const

const UI_RENDER_TOOL_NAMES = new Set<string>([
  'tuff_render_sandbox_ui',
  'tuff_render_ui',
  'tuff_render_widget',
  'tuff_render_chart',
  'tuff_render_form'
])

const MAX_UI_SANITIZE_DEPTH = 12
const MAX_UI_SANITIZE_NODES = 2048

function isUiRenderToolName(name: string | undefined): boolean {
  return typeof name === 'string' && UI_RENDER_TOOL_NAMES.has(name)
}

function matchUiEnvelopePrefix(value: string): string | null {
  for (const prefix of UI_RENDER_ENVELOPE_PREFIXES) {
    if (value.startsWith(prefix)) return prefix
  }
  return null
}

function sliceUtf8Bytes(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  let end = 0
  let bytes = 0
  while (end < value.length) {
    const point = value.codePointAt(end)!
    const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
    if (bytes + width > maxBytes) break
    bytes += width
    end += point > 0xffff ? 2 : 1
  }
  return value.slice(0, end)
}

function boundedPartText(value: string, limit = PART_TEXT_LIMIT): string {
  if (Buffer.byteLength(value, 'utf8') <= limit) return value
  const budget = Math.max(0, limit - Buffer.byteLength(TRUNCATION_NOTICE, 'utf8'))
  return sliceUtf8Bytes(value, budget) + TRUNCATION_NOTICE
}

function createTextRedactor(
  options?: WorkspaceMessageAssemblerOptions
): ((text: string) => string) | null {
  const custom = options?.redactText
  const secrets = options?.secrets?.filter(
    (secret) => typeof secret === 'string' && secret.length > 0
  )
  const hasSecrets = Boolean(secrets && secrets.length > 0)
  if (!custom && !hasSecrets) return null
  return (text: string): string => {
    let next = text
    if (hasSecrets) {
      const redactor = new StreamSecretRedactor(secrets!)
      next = redactor.write(next) + redactor.flush()
    }
    if (custom) {
      next = custom(next)
    }
    return next
  }
}

/**
 * Always-on redactor for widened 512 KiB UI render payloads (`tool-input-delta`, `tool-input-end`,
 * `tool-output-delta`, `tool-result`): runs CoreApp's inline credential detector +
 * `StreamSecretRedactor` even when production callers omit `options.secrets`.
 */
function createUiTextRedactor(
  options?: WorkspaceMessageAssemblerOptions
): (text: string) => string {
  const custom = options?.redactText
  const secrets =
    options?.secrets?.filter((secret) => typeof secret === 'string' && secret.length > 0) ?? []
  return (text: string): string => {
    let next = redactOrchestrationText(text, secrets).text
    if (custom) {
      next = custom(next)
    }
    return next
  }
}

function sanitizeUiStructuredValue(
  value: unknown,
  redact: ((text: string) => string) | null,
  depth = 0,
  state: { nodes: number } = { nodes: 0 }
): unknown {
  state.nodes += 1
  if (state.nodes > MAX_UI_SANITIZE_NODES || depth > MAX_UI_SANITIZE_DEPTH) {
    return '[truncated]'
  }
  if (typeof value === 'string') {
    const redacted = redact ? redact(value) : value
    return sliceUtf8Bytes(redacted, UI_PART_TEXT_LIMIT)
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (typeof value === 'bigint') return value.toString()
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const result: unknown[] = []
    for (let i = 0; i < value.length && i < 256; i++) {
      let entry: unknown
      try {
        entry = value[i]
      } catch {
        entry = '[unreadable]'
      }
      result.push(sanitizeUiStructuredValue(entry, redact, depth + 1, state))
    }
    return result
  }
  if (value instanceof String || value instanceof Number || value instanceof Boolean) {
    const primitive = value.valueOf()
    return typeof primitive === 'string' && redact ? redact(primitive) : primitive
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    const raw = value instanceof Error ? value.message || String(value) : String(value)
    return redact ? redact(raw) : raw
  }
  const out: Record<string, unknown> = {}
  let keys: string[]
  try {
    keys = Object.keys(value)
  } catch {
    return '[unreadable]'
  }
  for (let i = 0; i < keys.length && i < 256; i++) {
    const key = keys[i]!
    let nested: unknown
    try {
      nested = (value as Record<string, unknown>)[key]
    } catch {
      nested = '[unreadable]'
    }
    out[key.slice(0, 256)] = sanitizeUiStructuredValue(nested, redact, depth + 1, state)
  }
  return out
}

function redactJsonValueStrings(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((item) => redactJsonValueStrings(item, redact))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactJsonValueStrings(nested, redact)
    }
    return out
  }
  return value
}

/**
 * Redacts a UI render envelope (`tuff:<kind>:<json>`) without corrupting its JSON syntax by
 * redacting string leaf values inside the parsed object before re-serializing.
 */
function redactUiEnvelope(
  envelope: string,
  prefix: string,
  redact: ((text: string) => string) | null
): string {
  if (!redact) return envelope
  const body = envelope.slice(prefix.length)
  try {
    const parsed: unknown = JSON.parse(body)
    return `${prefix}${JSON.stringify(redactJsonValueStrings(parsed, redact))}`
  } catch {
    return redact(envelope)
  }
}

function printableToolInput(
  value: unknown,
  redact: ((text: string) => string) | null,
  uiTool = false
): string {
  if (uiTool) {
    const safe = sanitizeUiStructuredValue(value, redact)
    const text = typeof safe === 'string' ? safe : (JSON.stringify(safe ?? null, null, 2) ?? 'null')
    const byteLength = Buffer.byteLength(text, 'utf8')
    if (byteLength <= UI_PART_TEXT_LIMIT) return text
    return JSON.stringify({
      truncated: true,
      reason: 'UI payload exceeded size budget',
      byteLength
    })
  }
  const safe = sanitizeToolOutputForRuntime(value)
  const raw = typeof safe === 'string' ? safe : (JSON.stringify(safe ?? null, null, 2) ?? 'null')
  return boundedPartText(redact ? redact(raw) : raw)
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
  /** Optional runtime secrets scrubbed via `StreamSecretRedactor` before size bounding. */
  secrets?: readonly string[]
  /** Optional custom text redactor composed after `StreamSecretRedactor`. */
  redactText?: (text: string) => string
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
  private readonly redactText: ((text: string) => string) | null
  private readonly redactUiText: (text: string) => string
  private newContent = ''

  constructor(
    private readonly initial: StoredConversationMessage,
    turnId: string,
    options?: WorkspaceMessageAssemblerOptions
  ) {
    this.redactText = createTextRedactor(options)
    this.redactUiText = createUiTextRedactor(options)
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
        if (tool && tool.status === 'running') {
          const combined = (tool.logs ?? '') + event.delta
          if (isUiRenderToolName(tool.name)) {
            const safe = this.redactUiText(combined)
            // Keep streaming partial JSON clean up to the dedicated UI cap without injecting a
            // `[truncated]` marker that would corrupt an open HTML/CSS JSON string.
            tool.logs = sliceUtf8Bytes(safe, UI_PART_TEXT_LIMIT)
          } else {
            tool.logs = boundedPartText(this.redactText ? this.redactText(combined) : combined)
          }
        }
        return
      }
      case 'tool-input-end': {
        const tool = this.tools.get(event.callId)
        if (tool) {
          const isUi = isUiRenderToolName(tool.name)
          tool.input = printableToolInput(
            event.input,
            isUi ? this.redactUiText : this.redactText,
            isUi
          )
          tool.logs = undefined
        }
        return
      }
      case 'tool-output-delta': {
        const tool = this.tools.get(event.callId)
        if (tool && (tool.status === 'running' || tool.status === 'pending')) {
          const next =
            event.output !== undefined ? event.output : `${tool.logs ?? ''}${event.delta ?? ''}`
          if (!next) {
            tool.logs = undefined
          } else if (isUiRenderToolName(tool.name) || matchUiEnvelopePrefix(next) !== null) {
            const safe = this.redactUiText(next)
            tool.logs = sliceUtf8Bytes(safe, UI_PART_TEXT_LIMIT)
          } else {
            tool.logs = boundedPartText(this.redactText ? this.redactText(next) : next)
          }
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
        const rawOutput = event.output
        const uiPrefix = typeof rawOutput === 'string' ? matchUiEnvelopePrefix(rawOutput) : null
        const isUiPayload = !event.isError && (uiPrefix !== null || isUiRenderToolName(tool.name))
        if (isUiPayload && typeof rawOutput === 'string') {
          const safeOutput = uiPrefix
            ? redactUiEnvelope(rawOutput, uiPrefix, this.redactUiText)
            : this.redactUiText(rawOutput)
          if (Buffer.byteLength(safeOutput, 'utf8') > UI_PART_TEXT_LIMIT) {
            // Never slice a UI render envelope mid-JSON; surface a clean bounded error instead.
            tool.status = 'error'
            tool.output = undefined
            tool.error = UI_PAYLOAD_TOO_LARGE_ERROR
          } else {
            tool.output = safeOutput
            tool.error = undefined
          }
          return
        }
        const output = sanitizeToolOutputForRuntime(rawOutput)
        const serialized =
          typeof output === 'string' ? output : (JSON.stringify(output ?? null) ?? 'null')
        const redacted = this.redactText ? this.redactText(serialized) : serialized
        const text = boundedPartText(redacted)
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
          ? {
              ...part,
              text: boundedPartText(this.redactText ? this.redactText(part.text) : part.text)
            }
          : part.type === 'tool-call' && part.logs !== undefined
            ? {
                ...part,
                logs:
                  isUiRenderToolName(part.name) || matchUiEnvelopePrefix(part.logs) !== null
                    ? sliceUtf8Bytes(
                        this.redactText ? this.redactText(part.logs) : part.logs,
                        UI_PART_TEXT_LIMIT
                      )
                    : printableToolInput(part.logs, this.redactText, false)
              }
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
