import type {
  AiAttachment,
  AiMessagePart,
  AiToolCallPart
} from '@talex-touch/tuffex-ai/ai-elements'
import type { ReasoningEffortSetting } from '@talex-touch/utils/intelligence/reasoning-effort'
import type { StreamController } from '@talex-touch/utils/transport'
import type {
  IntelligenceChatPayload,
  IntelligenceHomeSurfaceMetadata,
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceMessage,
  IntelligenceMessageAttachment,
  IntelligencePartEvent,
  IntelligenceReasoningEffort,
  IntelligenceReasoningEffortStatus,
  IntelligenceReasoningLevel,
  IntelligenceStreamOptions,
  IntelligenceUsageInfo
} from '@talex-touch/utils/types/intelligence'
import type { ComputedRef } from 'vue'
import type { ConversationError } from './conversation-error-display'
import {
  normalizeReasoningEffort,
  normalizeReasoningEffortDecision
} from '@talex-touch/utils/intelligence/reasoning-effort'
import { useIntelligenceSdk } from '@talex-touch/utils/renderer'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  SANDBOX_UI_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import {
  INTELLIGENCE_HOME_SURFACE,
  PI_CLI_PROVIDER_ID
} from '@talex-touch/utils/types/intelligence'
import { computed, getCurrentScope, onScopeDispose, ref, toRaw } from 'vue'
import { toModelAttachments } from './attachment-payload'
import { INTERRUPTED_TOOL_CALL_ERROR } from '@talex-touch/intelligence-uikit/utils'
import {
  CONVERSATION_ERROR_EMPTY_RESPONSE,
  isGovernanceFailure,
  resolveConversationError
} from './conversation-error-display'

/**
 * `text.chat` is registered as `IntelligenceCapabilityType.CHAT`, and main's
 * `resolveCapabilityMethod` only hands out `chatStream` for the `chat` type — every other
 * capability id falls back to a non-streaming method, so this is the one id that can stream.
 */
const CHAT_CAPABILITY_ID = 'text.chat'

/**
 * Used only when the caller supplies no `leadNote`. HomePage injects the catalog wording, so this
 * never reaches a model in the shipped app; it exists so a caller that forgets still sends a
 * conversation that opens with the user rather than one a provider rejects.
 */
function defaultLeadNote(lead: string): string {
  return `At the start of this conversation you said to the user: "${lead}"`
}

export type ConversationRole = 'user' | 'assistant'
export type ConversationMessageStatus = 'complete' | 'streaming' | 'failed'

/**
 * What the backend reported about the turn that produced a message. Everything here arrives on the
 * stream events themselves, so recording it costs nothing extra and is what the side panel shows.
 */
export interface ConversationTurnMeta {
  provider?: string
  model?: string
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  /** Prompt tokens the provider served from its cache, when it reported any. */
  cacheReadTokens?: number
  /** Prompt tokens written to the provider cache, when it reported any. */
  cacheWriteTokens?: number
  /** Number of underlying model calls represented by this turn, when reported. */
  modelCalls?: number
  latencyMs?: number
  ttftMs?: number
  coordinator?: string
  /** How many times the provider compacted its context while producing this turn. */
  compactions?: number
  /**
   * The reasoning effort the turn asked for; absent when the composer was on auto. The three
   * reasoning fields are flat primitives on purpose: this object is spread off a reactive message
   * and saved through `structuredClone`, and a nested object would come along as a Proxy.
   */
  reasoningRequested?: IntelligenceReasoningEffort
  /** The level the answering route actually ran at; absent when nothing was sent. */
  reasoningApplied?: IntelligenceReasoningLevel
  /** How the request resolved on the provider that answered. */
  reasoningStatus?: IntelligenceReasoningEffortStatus
  /** Local-only provider/CLI switch boundary metadata (never synced to cloud). */
  providerHandoff?: {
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
  /** Local-only compact CLI switch marker for external CLI transitions (never synced to cloud). */
  cliSwitch?: {
    from: string
    to: string
    fromKind?: string
    toKind?: string
    mode: 'portable' | 'delta' | 'pi_replay' | 'native'
    at: number
  }
}

export interface ConversationMessage {
  id: string
  role: ConversationRole
  content: string
  status: ConversationMessageStatus
  error?: ConversationError
  meta?: ConversationTurnMeta
  /**
   * When Main created the message, in epoch ms. Only messages read back from the workspace carry
   * it; a streaming assistant message's value is the moment its turn began.
   */
  createdAt?: number
  /**
   * Display URLs owned by the composer or issued for Main-managed attachment copies.
   * Object URLs are never used as durable references or sent unchanged across processes.
   */
  attachments?: AiAttachment[]
  /**
   * The subset of {@link attachments} that reached the model, resolved to bytes at send time.
   *
   * Kept on the message rather than recomputed per turn because a retry has to carry the same
   * images the first attempt did, and by then the composer has long since let go of them. Its
   * absence is also what the view reads as "this stayed local".
   */
  modelAttachments?: IntelligenceMessageAttachment[]
  /**
   * A voice message's recording (Main's copy, played from `url`). The message's `content` is its
   * transcript, which is what the model read.
   */
  voice?: ConversationVoice
  /**
   * Heterogeneous content assembled from stream part events (reasoning spans,
   * tool calls) interleaved with text. `content` stays the plain-text
   * concatenation — the provider context, title source and fallback rendering.
   */
  parts?: AiMessagePart[]
}

export interface ConversationVoice {
  url: string
  durationMs?: number
}

/** Provider / model the next turn should run on, as chosen in the model pill. */
export interface ConversationRouting {
  providerId?: string
  model?: string
}

/**
 * The slice of the intelligence SDK this conversation needs. Declared structurally rather than
 * imported wholesale so tests can pass a two-method double instead of stubbing the full domain SDK.
 */
export interface ConversationIntelligenceSdk {
  stream: (
    capabilityId: string,
    payload: IntelligenceChatPayload,
    options: IntelligenceStreamOptions<string>,
    invokeOptions?: IntelligenceInvokeOptions
  ) => Promise<StreamController>
  text: {
    chat: (
      payload: IntelligenceChatPayload,
      options?: IntelligenceInvokeOptions
    ) => Promise<IntelligenceInvokeResult<string>>
  }
}

/** A projection of Main-owned state; submitting never starts a renderer-owned turn. */
export interface WorkspaceConversationAdapter {
  readonly messages: ConversationMessage[]
  readonly isStreaming: boolean
  readonly isCompacting: boolean
  send: (
    text: string,
    attachments?: AiAttachment[],
    options?: ConversationSendOptions
  ) => Promise<void>
  stop: () => void
  retry: () => Promise<void>
  reset?: () => void
  restore?: (messages: ConversationMessage[]) => void
}

export interface UseHomeConversationOptions {
  /** Injectable for tests; defaults to the renderer intelligence SDK. */
  sdk?: ConversationIntelligenceSdk
  /** Home uses the durable workspace authority; absence preserves standalone SDK consumers. */
  workspace?: () => WorkspaceConversationAdapter | undefined
  /** Read at send time, not at setup, so changing the model mid-conversation takes effect. */
  routing?: () => ConversationRouting | undefined
  /**
   * Whether main may add the user's imported skills and rules to this turn — the composer's Auto
   * Context switch. A getter for the same reason routing is one, and defaulted on to match
   * `appSetting.tools.autoContext`.
   */
  autoContext?: () => boolean
  /** Live Home thread identity, allocated before the first send and never inferred from UI state. */
  identity?: () => { conversationId: string; projectId: string | null }
  /**
   * The composer's reasoning effort, read at send time like `routing`. `auto` — or no getter — puts
   * nothing on the request, so every route keeps its own default.
   */
  reasoningEffort?: () => ReasoningEffortSetting | undefined
  /**
   * Wording of the system note that carries assistant messages sent before the user's first
   * message — the Home opening — on every turn. Model-facing text is locale text, so HomePage
   * supplies it from the catalog; the default only keeps the payload well-formed without it.
   */
  leadNote?: (lead: string) => string
}

export interface ConversationSendOptions {
  /**
   * An assistant message to open the thread with, ahead of the user's: the Home opening the reader
   * saw above the composer. Taken only when the thread is still empty, and stored like any other
   * settled reply.
   */
  lead?: string
}

export interface UseHomeConversationReturn {
  messages: ComputedRef<ConversationMessage[]>
  isStreaming: ComputedRef<boolean>
  isEmpty: ComputedRef<boolean>
  /** True while the provider reports an in-flight context compaction. */
  isCompacting: ComputedRef<boolean>
  /** Metadata of the most recent settled assistant turn, for the side panel. */
  lastTurn: ComputedRef<ConversationTurnMeta | undefined>
  send: (
    text: string,
    attachments?: AiAttachment[],
    options?: ConversationSendOptions
  ) => Promise<void>
  stop: () => void
  retry: () => Promise<void>
  /** Drops the thread and cancels any turn in flight — used when navigating to a blank `/home`. */
  reset: () => void
  /** Replaces the thread with a stored one. */
  restore: (restored: ConversationMessage[]) => void
}

export function useHomeConversation(
  options: UseHomeConversationOptions = {}
): UseHomeConversationReturn {
  const sdk = options.sdk ?? useIntelligenceSdk()
  const messages = ref<ConversationMessage[]>([])
  const streaming = ref(false)
  /** Transient by design: never persisted — a reloaded thread is not "compacting". */
  const compacting = ref(false)

  function resolveInvokeOptions(): IntelligenceInvokeOptions {
    const routing = options.routing?.()
    const reasoningEffort = normalizeReasoningEffort(options.reasoningEffort?.())
    const metadata: IntelligenceHomeSurfaceMetadata = {
      surface: INTELLIGENCE_HOME_SURFACE,
      operation: INTELLIGENCE_HOME_SURFACE,
      autoContext: options.autoContext?.() !== false,
      ...(options.identity?.() ?? {})
    }
    // The surface marker rides every turn, pinned model or not: it is what tells main this is a
    // user conversation rather than a capability test running on the same `text.chat` id.
    //
    // Deliberately no `caller`: main counts these turns as `core.home.conversation` from the
    // surface marker (`resolveUsageCaller` in `intelligence-sdk.ts`). A Home-surface request that
    // names a caller is refused by the Pi native-session guard (`resolveHomeSessionContext` in
    // `providers/pi-cli-provider.ts`), which is how a plugin is kept from impersonating Home.
    return {
      ...(routing?.providerId ? { preferredProviderId: routing.providerId } : {}),
      ...(routing?.model ? { modelPreference: [routing.model] } : {}),
      // Omitted on auto rather than sent as a value: absence is what keeps every route as it was.
      ...(reasoningEffort ? { reasoningEffort } : {}),
      metadata
    }
  }

  let activeTurn: { cancel: () => void } | null = null

  /**
   * Globally unique, not a counter. Ids double as virtual-list keys and as
   * height-cache keys in the stream, and they persist with the thread — a
   * per-thread counter gave every conversation the same `user-1`, and a
   * restore could re-mint an id a dropped turn had already used. The role
   * prefix is for humans reading storage dumps.
   */
  function createMessage(
    role: ConversationRole,
    content: string,
    status: ConversationMessageStatus
  ): ConversationMessage {
    return { id: `${role}-${crypto.randomUUID()}`, role, content, status }
  }

  /**
   * Only settled turns are context. A `streaming` placeholder is empty by definition and a `failed`
   * one never carried an answer, so sending either would teach the model that blanks are valid
   * replies.
   *
   * Assistant messages ahead of the first user message — the Home opening — travel as one system
   * note instead of as turns. Anthropic rejects a conversation that does not open with the user, and
   * the note rides into the pi CLI's system prompt on every turn, native continuation included, where
   * a transcript line would be dropped. Position is the whole test: only an opening can precede the
   * user, so a reloaded thread converts the same way without a stored marker.
   */
  function summarizeCompletedVisualToolParts(parts: readonly AiMessagePart[] | undefined): string {
    if (!parts || parts.length === 0) return ''
    const summaries: string[] = []
    for (const part of parts) {
      if (part.type !== 'tool-call' || part.status !== 'done' || typeof part.output !== 'string') {
        continue
      }
      const output = part.output
      let kindLabel = ''
      let rawJson = ''
      if (output.startsWith(SANDBOX_UI_RESULT_PREFIX)) {
        kindLabel = 'interactive UI'
        rawJson = output.slice(SANDBOX_UI_RESULT_PREFIX.length)
      } else if (output.startsWith(UI_RESULT_PREFIX)) {
        kindLabel = 'UI'
        rawJson = output.slice(UI_RESULT_PREFIX.length)
      } else if (output.startsWith(CHART_RESULT_PREFIX)) {
        kindLabel = 'chart'
        rawJson = output.slice(CHART_RESULT_PREFIX.length)
      } else if (output.startsWith(FORM_RESULT_PREFIX)) {
        kindLabel = 'form'
        rawJson = output.slice(FORM_RESULT_PREFIX.length)
      } else if (output.startsWith(WIDGET_RESULT_PREFIX)) {
        kindLabel = 'widget'
        rawJson = output.slice(WIDGET_RESULT_PREFIX.length)
      }
      if (!kindLabel) continue
      let title = ''
      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson) as { title?: unknown; description?: unknown }
          if (typeof parsed?.title === 'string' && parsed.title.trim()) {
            title = parsed.title.trim().slice(0, 120)
          }
        } catch {
          // Non-JSON payload fallback
        }
      }
      summaries.push(title ? `[Rendered ${kindLabel}: ${title}]` : `[Rendered ${kindLabel}]`)
    }
    return summaries.join('\n')
  }

  function toProviderMessages(): IntelligenceMessage[] {
    const settled = messages.value.filter((message) => message.status === 'complete')
    const firstUser = settled.findIndex((message) => message.role === 'user')
    const leadCount = firstUser === -1 ? settled.length : firstUser
    const lead = settled
      .slice(0, leadCount)
      .map((message) => message.content.trim())
      .filter(Boolean)
    const turns = settled.slice(leadCount)
    const provider = turns.map((message, index) => {
      const content =
        message.content.trim() || message.role !== 'assistant'
          ? message.content
          : summarizeCompletedVisualToolParts(message.parts)
      const base: IntelligenceMessage = { role: message.role, content }
      // Only the turn being answered carries its images. Re-sending the ones from earlier turns
      // would spill and re-upload them on every message that follows, for a model that has already
      // said what it saw. On a retry the failed placeholder is filtered out above, so the user
      // message being retried is again the last entry — its attachments ride along untouched.
      //
      // `toRaw`: read off a reactive message this is a Proxy, and the transport's structuredClone
      // rejects proxies — every turn carrying an image would fail at the IPC boundary.
      const attachments = index === turns.length - 1 ? toRaw(message.modelAttachments) : undefined
      return attachments?.length ? { ...base, attachments } : base
    })
    if (lead.length === 0) return provider
    const note = (options.leadNote ?? defaultLeadNote)(lead.join('\n\n'))
    return [{ role: 'system', content: note }, ...provider]
  }

  function dropMessage(target: ConversationMessage): void {
    const index = messages.value.findIndex((message) => message.id === target.id)
    if (index >= 0) {
      messages.value.splice(index, 1)
    }
  }

  async function runTurn(assistant: ConversationMessage): Promise<void> {
    const payload: IntelligenceChatPayload = { messages: toProviderMessages() }
    const invokeOptions = resolveInvokeOptions()
    const startedAt = Date.now()
    let firstTokenAt: number | null = null
    const markFirstToken = (): void => {
      if (!firstTokenAt) {
        firstTokenAt = Date.now()
        recordMeta({ ttftMs: firstTokenAt - startedAt })
      }
    }
    streaming.value = true

    /**
     * Merged rather than replaced: provider and model land on the first event, usage only on the
     * last, and a later event that omits a field must not erase what an earlier one reported.
     */
    const recordMeta = (patch: ConversationTurnMeta): void => {
      const next: ConversationTurnMeta = { ...(assistant.meta ?? {}) }
      // Only defined values are copied. Spreading the patch wholesale would let an `end` event that
      // omits `provider` overwrite the one `start` reported, blanking the side panel on completion.
      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) {
          ;(next as Record<string, unknown>)[key] = value
        }
      }
      assistant.meta = next
    }

    const recordUsage = (usage: IntelligenceUsageInfo | undefined): void => {
      if (!usage) return
      recordMeta({
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        cacheReadTokens: usage.cacheReadTokens
      })
    }

    /**
     * Written as one unit, unlike `recordMeta`: a later decision replaces the earlier one whole — a
     * fallback provider that sent nothing must clear the level the first provider's `start` named,
     * which a merge that skips absent fields would keep. Anything that is not a well-formed decision
     * is ignored rather than half-recorded.
     */
    const recordReasoning = (value: unknown): void => {
      const decision = normalizeReasoningEffortDecision(value)
      if (!decision) return
      const next: ConversationTurnMeta = {
        ...(assistant.meta ?? {}),
        reasoningRequested: decision.requested,
        reasoningStatus: decision.status
      }
      if (decision.applied) next.reasoningApplied = decision.applied
      else delete next.reasoningApplied
      assistant.meta = next
    }

    // A retried turn keeps its meta; the attempt about to run reports its own decision, and a stale
    // one would outlive a switch back to auto.
    if (
      assistant.meta &&
      (assistant.meta.reasoningRequested ||
        assistant.meta.reasoningApplied ||
        assistant.meta.reasoningStatus)
    ) {
      const {
        reasoningRequested: _requested,
        reasoningApplied: _applied,
        reasoningStatus: _status,
        ...rest
      } = assistant.meta
      assistant.meta = rest
    }

    // ------------------------------------------------------------------
    // Part assembly. Stream part events interleave with text deltas; each
    // handler mutates the reactive message so the view tracks every update.
    // ------------------------------------------------------------------

    const ensureParts = (): AiMessagePart[] => (assistant.parts ??= [])
    let reasoningStartedAt: number | null = null
    const toolStartedAt = new Map<string, number>()

    /**
     * High-water mark of the text and parts the provider has committed.
     *
     * Deltas are a preview: a provider whose agent retries a failed message discards what it
     * streamed for that message alone. Rolling back to this snapshot — rather than clearing the
     * bubble — is what keeps a tool loop's earlier text and tool cards on screen when the message
     * after them has to be written twice.
     */
    let committed = { contentLength: 0, partsLength: 0, textLength: 0 }

    const commitParts = (): void => {
      const parts = assistant.parts ?? []
      const last = parts[parts.length - 1]
      committed = {
        contentLength: assistant.content.length,
        partsLength: parts.length,
        // The next delta merges into this text part instead of starting a new one, so the part
        // count alone would not undo it.
        textLength: last?.type === 'text' ? last.text.length : 0
      }
    }

    /**
     * Upgrades the message to parts mode, folding the text streamed so far into a leading part.
     *
     * That text can be partly committed already, so the snapshot has to be restated in terms of
     * the part that now holds it — left alone, it would still say "zero parts" and the next
     * rollback would take the upgrade down with the attempt it was undoing.
     */
    const seedParts = (): void => {
      if (assistant.parts || !assistant.content) return
      assistant.parts = [{ type: 'text', text: assistant.content }]
      committed = {
        ...committed,
        partsLength: committed.contentLength > 0 ? 1 : 0,
        textLength: committed.contentLength
      }
    }

    const rollbackParts = (): void => {
      assistant.content = assistant.content.slice(0, committed.contentLength)
      const parts = assistant.parts
      if (parts) {
        // Truncated in place rather than replaced: the view renders this exact array instance.
        parts.length = committed.partsLength
        const last = parts[parts.length - 1]
        if (last?.type === 'text') last.text = last.text.slice(0, committed.textLength)
      }
      // The discarded attempt may have been cut off mid-thought; its span is gone with the parts
      // above, so a duration measured from it would land on whatever opens next.
      reasoningStartedAt = null
    }

    const appendTextPart = (delta: string): void => {
      const parts = ensureParts()
      const last = parts[parts.length - 1]
      if (last?.type === 'text') {
        last.text += delta
      } else {
        parts.push({ type: 'text', text: delta })
      }
    }

    const findOpenReasoning = () => {
      const parts = ensureParts()
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        const part = parts[index]
        if (part?.type === 'reasoning' && !part.done) return part
      }
      return undefined
    }

    const closeOpenReasoning = (): void => {
      if (!assistant.parts) return
      const reasoning = findOpenReasoning()
      if (!reasoning) return
      reasoning.done = true
      if (reasoningStartedAt !== null) reasoning.durationMs = Date.now() - reasoningStartedAt
      reasoningStartedAt = null
    }

    const findToolCall = (callId: string): AiToolCallPart | undefined => {
      const parts = ensureParts()
      for (let index = parts.length - 1; index >= 0; index -= 1) {
        const part = parts[index]
        if (part?.type === 'tool-call' && part.id === callId) return part
      }
      return undefined
    }

    const handlePartEvent = (event: IntelligencePartEvent): void => {
      // Handled before `ensureParts`, which would otherwise flip every plain-text turn into parts
      // mode — a healthy turn ends with a commit whether or not it used a single tool.
      if (event.kind === 'message-commit') {
        commitParts()
        return
      }
      if (event.kind === 'text-reset') {
        rollbackParts()
        return
      }
      // Compaction is provider bookkeeping, not content: a badge while it
      // runs, a count on the turn's meta for the side panel.
      if (event.kind === 'compaction-start') {
        compacting.value = true
        recordMeta({ compactions: (assistant.meta?.compactions ?? 0) + 1 })
        return
      }
      if (event.kind === 'compaction-end') {
        compacting.value = false
        return
      }

      if (!event.kind.startsWith('reasoning')) closeOpenReasoning()
      const parts = ensureParts()
      switch (event.kind) {
        case 'reasoning-start':
          reasoningStartedAt = Date.now()
          parts.push({ type: 'reasoning', text: '', done: false })
          break
        case 'reasoning-delta': {
          let reasoning = findOpenReasoning()
          if (!reasoning) {
            reasoningStartedAt = Date.now()
            reasoning = { type: 'reasoning', text: '', done: false }
            parts.push(reasoning)
          }
          reasoning.text += event.delta
          break
        }
        case 'reasoning-end': {
          const reasoning = findOpenReasoning()
          if (reasoning) {
            reasoning.done = true
            reasoning.durationMs =
              event.durationMs ??
              (reasoningStartedAt !== null ? Date.now() - reasoningStartedAt : undefined)
          }
          reasoningStartedAt = null
          break
        }
        case 'tool-start': {
          const existing = findToolCall(event.callId)
          if (!existing) {
            toolStartedAt.set(event.callId, Date.now())
            parts.push({ type: 'tool-call', id: event.callId, name: event.name, status: 'running' })
          } else if (!existing.name && event.name) {
            existing.name = event.name
          }
          break
        }
        case 'tool-input-delta': {
          const tool = findToolCall(event.callId)
          // Streaming argument JSON doubles as the "live" log line until the
          // input settles. Append verbatim without truncation so streaming UI specs
          // (e.g. `tuff_render_sandbox_ui`) can parse partial JSON live.
          if (tool && event.delta) {
            tool.logs = (tool.logs ?? '') + event.delta
          }
          break
        }
        case 'tool-input-end': {
          const tool = findToolCall(event.callId)
          if (tool) {
            tool.input =
              typeof event.input === 'string' ? event.input : JSON.stringify(event.input, null, 2)
            tool.logs = undefined
          }
          break
        }
        case 'tool-output-delta': {
          const tool = findToolCall(event.callId)
          if (tool && (tool.status === 'running' || tool.status === 'pending')) {
            const next =
              event.output !== undefined ? event.output : `${tool.logs ?? ''}${event.delta ?? ''}`
            tool.logs = next || undefined
          }
          break
        }
        case 'tool-result': {
          const tool = findToolCall(event.callId)
          if (tool) {
            tool.status = event.isError ? 'error' : 'done'
            tool.logs = undefined
            const startedAt = toolStartedAt.get(event.callId)
            if (startedAt !== undefined) {
              tool.durationMs = Date.now() - startedAt
              toolStartedAt.delete(event.callId)
            }
            if (event.isError) tool.error = event.output
            else tool.output = event.output
          }
          break
        }
      }
    }

    let settle: (() => void) | null = null
    const finished = new Promise<void>((resolve) => {
      settle = resolve
    })

    let settled = false
    let nativePiSessionStarted = false
    let hasProviderActivity = false
    let controller: StreamController | null = null
    let cancelRequested = false

    const conclude = (): void => {
      settled = true
      // A turn can end (complete, fail or cancel) with spans still open — a
      // reasoning block mid-thought or a tool that never reported back. Leaving
      // them "active" would render spinners on a dead turn forever.
      for (const part of assistant.parts ?? []) {
        if (part.type === 'reasoning' && !part.done) part.done = true
        if (part.type === 'tool-call' && (part.status === 'running' || part.status === 'pending')) {
          part.status = 'error'
          part.error = INTERRUPTED_TOOL_CALL_ERROR
        }
      }
      recordMeta({ latencyMs: Date.now() - startedAt })
      activeTurn = null
      streaming.value = false
      // A `compaction_end` lost to a dying process must not strand the badge.
      compacting.value = false
      settle?.()
    }

    const hasCompletedVisualToolPart = (): boolean =>
      Boolean(
        assistant.parts?.some(
          (part) =>
            part.type === 'tool-call' &&
            part.status === 'done' &&
            typeof part.output === 'string' &&
            (part.output.startsWith(SANDBOX_UI_RESULT_PREFIX) ||
              part.output.startsWith(UI_RESULT_PREFIX) ||
              part.output.startsWith(CHART_RESULT_PREFIX) ||
              part.output.startsWith(FORM_RESULT_PREFIX) ||
              part.output.startsWith(WIDGET_RESULT_PREFIX))
        )
      )

    const complete = (): void => {
      if (settled) return
      if (assistant.content.trim() || hasCompletedVisualToolPart()) {
        assistant.status = 'complete'
      } else {
        // A stream that ends without text leaves an empty bubble, which reads as a frozen UI.
        assistant.status = 'failed'
        assistant.error = { code: CONVERSATION_ERROR_EMPTY_RESPONSE, detail: '' }
      }
      conclude()
    }

    const fail = (error: unknown): void => {
      if (settled) return
      assistant.status = 'failed'
      assistant.error = resolveConversationError(error)
      conclude()
    }

    /**
     * Streaming fails in ways plain invocation survives — a provider without `chatStream` raises
     * before it produces any activity. Retrying after content, structured parts, or usage landed
     * can bill the same request twice, so provider inactivity makes this safe, not the error shape.
     */
    const fallback = async (streamError: unknown): Promise<void> => {
      try {
        const result = await sdk.text.chat(payload, invokeOptions)
        if (settled) return
        assistant.content = typeof result?.result === 'string' ? result.result : ''
        recordMeta({ provider: result?.provider, model: result?.model })
        recordUsage(result?.usage)
        recordReasoning(result?.reasoningEffort)
        complete()
      } catch (fallbackError) {
        // The fallback ran the same request without streaming, so its failure describes the
        // request better; the stream error only stands in when the fallback said nothing.
        fail(fallbackError ?? streamError)
      }
    }

    const handlers: IntelligenceStreamOptions<string> = {
      onStart: (event) => {
        nativePiSessionStarted =
          event.provider === PI_CLI_PROVIDER_ID &&
          typeof invokeOptions.metadata?.conversationId === 'string'
        recordMeta({ provider: event.provider, model: event.model })
        recordReasoning(event.reasoningEffort)
      },
      onDelta: (delta, event) => {
        if (settled || !delta) return
        markFirstToken()
        hasProviderActivity = true
        assistant.content += delta
        // Only messages that carry structured parts maintain the parallel
        // parts view — a plain text turn stays a plain `content` string.
        if (assistant.parts) {
          closeOpenReasoning()
          appendTextPart(delta)
        }
        // The routed backend can only name the effective provider once it has picked one, which for
        // a fallback chain is after the first delta rather than at `start`.
        if (!assistant.meta?.model) recordMeta({ provider: event.provider, model: event.model })
      },
      onPartEvent: (partEvent) => {
        if (settled) return
        // Bookkeeping, not content: seeding a text part off a commit would put every turn into
        // parts mode, a rollback that arrives before anything survived must leave the turn
        // eligible for the non-streaming fallback below, and a compaction says nothing about
        // whether this turn produced output.
        if (
          partEvent.kind === 'message-commit' ||
          partEvent.kind === 'text-reset' ||
          partEvent.kind === 'compaction-start' ||
          partEvent.kind === 'compaction-end'
        ) {
          handlePartEvent(partEvent)
          return
        }
        markFirstToken()
        hasProviderActivity = true
        // The first structured event upgrades the message to parts mode; the
        // text accumulated so far becomes the leading text part.
        seedParts()
        handlePartEvent(partEvent)
      },
      onUsage: (usage) => {
        hasProviderActivity = true
        recordUsage(usage)
      },
      onEnd: (event) => {
        recordMeta({ provider: event?.provider, model: event?.model })
        recordUsage(event?.usage)
        // `end` is where the decision the turn actually ran under lands: a fallback provider's
        // `start` never reaches here, and Tuff Nexus reports its own mid-stream.
        recordReasoning(event?.reasoningEffort)
        complete()
      },
      onError: (error) => {
        if (settled) return
        // A refusal (the usage limit, credits, sign-in, permission) answers the same without
        // streaming: a second request would only be refused again, so the stream's own words stand.
        if (hasProviderActivity || nativePiSessionStarted || isGovernanceFailure(error)) {
          fail(error)
          return
        }
        void fallback(error)
      }
    }

    activeTurn = {
      cancel: () => {
        if (settled) return
        cancelRequested = true
        controller?.cancel()
        if (assistant.content.trim()) {
          assistant.status = 'complete'
        } else {
          // Cancelled before anything arrived — an empty bubble is worse than no bubble.
          dropMessage(assistant)
        }
        conclude()
      }
    }

    try {
      controller = await sdk.stream(CHAT_CAPABILITY_ID, payload, handlers, invokeOptions)
      if (cancelRequested) controller.cancel()
    } catch (error) {
      if (settled) return
      // `stream()` rejects when the stream never starts (no stream-capable transport, handshake
      // failure). A defensive activity check also prevents a non-conforming transport from
      // triggering a second billable request after invoking a handler before rejecting.
      if (hasProviderActivity || nativePiSessionStarted || isGovernanceFailure(error)) fail(error)
      else await fallback(error)
      return
    }

    await finished
  }

  let turnGeneration = 0

  async function send(
    rawText: string,
    attachments?: AiAttachment[],
    sendOptions: ConversationSendOptions = {}
  ): Promise<void> {
    if (options.workspace) {
      const workspace = options.workspace()
      if (!workspace) throw new Error('CONVERSATION_WORKSPACE_UNAVAILABLE')
      await workspace.send(rawText, attachments, sendOptions)
      return
    }
    const text = rawText.trim()
    if (!text || streaming.value) return

    // Only an unstarted thread takes a lead, and in the same flush as the user message: the lead is
    // this conversation's first message, never one inserted into a thread that already has history.
    const lead = sendOptions.lead?.trim()
    if (lead && messages.value.length === 0) {
      messages.value.push(createMessage('assistant', lead, 'complete'))
    }

    const user = createMessage('user', text, 'complete')
    if (attachments && attachments.length > 0) user.attachments = attachments
    messages.value.push(user)
    messages.value.push(createMessage('assistant', '', 'streaming'))

    // Mutating the pushed objects directly would bypass the array's reactive proxy, so the
    // streaming deltas would never reach the view. Read them back to get the tracked instances.
    const sent = messages.value[messages.value.length - 2]
    const assistant = messages.value[messages.value.length - 1]
    if (!assistant) return

    // Claimed before the attachment read rather than inside `runTurn`: reading bytes back out of an
    // object URL is asynchronous, and a second Enter in that window would otherwise open a parallel
    // turn against the same thread.
    const generation = ++turnGeneration
    streaming.value = true

    try {
      // Resolved after the bubbles are on screen so the composer's send animation still finds the
      // user message on the next tick. Whatever cannot be carried is simply left out.
      if (sent && attachments?.length) {
        const carried = await toModelAttachments(attachments)
        if (generation !== turnGeneration) {
          if (assistant.status === 'streaming' && !assistant.content.trim()) {
            dropMessage(assistant)
          }
          return
        }
        if (carried.length > 0) sent.modelAttachments = carried
      }

      if (generation !== turnGeneration) {
        if (assistant.status === 'streaming' && !assistant.content.trim()) {
          dropMessage(assistant)
        }
        return
      }

      await runTurn(assistant)
    } catch (error) {
      if (generation === turnGeneration) {
        if (assistant.status === 'streaming' && !assistant.content.trim()) {
          dropMessage(assistant)
        }
        streaming.value = false
      }
      throw error
    } finally {
      if (generation === turnGeneration && !activeTurn) {
        streaming.value = false
      }
    }
  }

  async function retry(): Promise<void> {
    if (options.workspace) {
      const workspace = options.workspace()
      if (!workspace) throw new Error('CONVERSATION_WORKSPACE_UNAVAILABLE')
      await workspace.retry()
      return
    }
    if (streaming.value) return

    const last = messages.value[messages.value.length - 1]
    if (!last || last.role !== 'assistant' || last.status !== 'failed') return

    last.content = ''
    last.error = undefined
    last.parts = undefined
    last.status = 'streaming'

    await runTurn(last)
  }

  function stop(): void {
    if (options.workspace) {
      options.workspace()?.stop()
      return
    }
    turnGeneration += 1
    if (activeTurn) {
      activeTurn.cancel()
    } else if (streaming.value) {
      const last = messages.value[messages.value.length - 1]
      if (
        last &&
        last.role === 'assistant' &&
        last.status === 'streaming' &&
        !last.content.trim()
      ) {
        dropMessage(last)
      }
      streaming.value = false
    }
  }

  /**
   * Cancels before clearing, in both cases: a turn left running would keep appending deltas to a
   * message that is no longer in the list, and its `conclude` would flip `streaming` back off under
   * whatever thread had replaced it.
   */
  function discardActiveTurn(): void {
    // Through the turn's own cancel, not the raw controller. Cancelling the controller alone left
    // `settled` false, with two consequences:
    //
    //   - the non-streaming fallback has no controller to cancel, so when its awaited chat call
    //     resolved it still ran complete() -> conclude(), nulling activeTurn and flipping
    //     streaming off under whatever turn had since replaced it (#824)
    //   - `await finished` in runTurn was only ever resolved by conclude(), and StreamController
    //     guarantees no further callbacks after cancel(), so it stayed pending for the life of the
    //     window, retaining the whole turn closure (#825)
    //
    // cancel() is a no-op on an already-settled turn, so this stays safe to call at any time.
    turnGeneration += 1
    activeTurn?.cancel()
    activeTurn = null
    streaming.value = false
  }

  function reset(): void {
    if (options.workspace) {
      options.workspace()?.reset?.()
      messages.value = []
      return
    }
    discardActiveTurn()
    messages.value = []
  }

  function restore(restored: ConversationMessage[]): void {
    if (options.workspace) {
      options.workspace()?.restore?.(restored)
      messages.value = restored.map((message) => ({ ...message }))
      return
    }
    discardActiveTurn()
    messages.value = restored.map((message) => ({ ...message }))
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      // Same reason as discardActiveTurn: cancelling the controller alone leaves `await finished`
      // pending, which retains the turn closure past the scope that owned it.
      turnGeneration += 1
      activeTurn?.cancel()
      activeTurn = null
      streaming.value = false
    })
  }

  const visibleMessages = computed(() => options.workspace?.()?.messages ?? messages.value)

  return {
    messages: visibleMessages,
    isStreaming: computed(() => options.workspace?.()?.isStreaming ?? streaming.value),
    isEmpty: computed(() => visibleMessages.value.length === 0),
    isCompacting: computed(() => options.workspace?.()?.isCompacting ?? compacting.value),
    lastTurn: computed(() => {
      for (let index = visibleMessages.value.length - 1; index >= 0; index -= 1) {
        const message = visibleMessages.value[index]
        if (message?.role === 'assistant' && message.meta) return message.meta
      }
      return undefined
    }),
    send,
    stop,
    retry,
    reset,
    restore
  }
}
