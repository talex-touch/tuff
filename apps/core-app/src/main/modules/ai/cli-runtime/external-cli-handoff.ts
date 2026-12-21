import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import type { WorkspaceHandoffToTerminalResult } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { readFile } from 'node:fs/promises'
import { redactOrchestrationText } from '../../session-orchestration/errors'
import type { CliRuntimeKind, ClosedCliConversationSession } from './types'
import { localAiCliProviderForKind } from './driver-resolver'

export type HerdrLaunchableCliKind =
  | 'omp'
  | 'oh-my-pi'
  | 'claude'
  | 'codex'
  | 'opencode'
  | 'gemini'
  | 'kiro'
  | 'cursor'
  | 'pi'

export interface HerdrLaunchExternalCliRequest {
  kind: HerdrLaunchableCliKind
  cwd?: string
  nativeSessionId?: string
  label?: string
  conversationId?: string
  title?: string
  on?: string | null
  labels?: Record<string, string>
  cols?: number
  rows?: number
}

export interface HerdrLaunchExternalCliResult {
  address: string
  mode: 'herdr' | 'local-pty'
  kind: string
  provider: string
  cwd: string
  nativeSessionId?: string
  session?: unknown
}

export interface ExternalCliHandoffRequest {
  conversationId: string
  kind: CliRuntimeKind
  cwd: string
  title?: string
  cols?: number
  rows?: number
}

export interface TerminalDeltaMessage {
  externalId?: string
  role: 'user' | 'assistant'
  content: string
  createdAt?: number
}

export interface ReclaimFromTerminalRequest {
  conversationId: string
  kind: CliRuntimeKind
  /** Optional explicit path to the CLI native JSONL transcript file. */
  nativeSessionFile?: string | null
  /** Require force=true to forcibly detach an active terminal before reclaiming. */
  force?: boolean
  /** Optional secret values to scrub before persisting imported messages. */
  secrets?: readonly string[]
}

export interface ReclaimFromTerminalResult {
  conversationId: string
  reclaimed: boolean
  importedMessages: number
  syncedThroughMessageSeq: number | null
}

export interface ExternalCliHandoffDeps {
  closeConversationSession: (
    conversationId: string,
    kind?: CliRuntimeKind
  ) => Promise<ClosedCliConversationSession | null>
  getPersistedSession?: (
    conversationId: string,
    provider: LocalAiCliProviderId
  ) => Promise<{
    nativeSessionId: string
    projectRoot: string
    syncedThroughMessageSeq?: number | null
  } | null>
  launchExternalCliTerminal?: (
    request: HerdrLaunchExternalCliRequest
  ) => Promise<HerdrLaunchExternalCliResult>
  /** Returns true if a terminal PTY is still holding the session open. */
  isTerminalSessionActive?: (conversationId: string) => Promise<boolean> | boolean
  /** Forcefully closes an active terminal PTY when `force: true`. */
  closeTerminalSession?: (conversationId: string) => Promise<void>
  /** Optional provider-specific reader returning incremental messages created in the terminal. */
  readDeltaMessages?: (params: {
    conversationId: string
    kind: CliRuntimeKind
    nativeSessionId?: string
    nativeSessionFile?: string | null
    afterExternalIds: ReadonlySet<string>
  }) => Promise<TerminalDeltaMessage[]>
  /** Lists already-persisted conversation messages (for idempotent dedupe & next seq). */
  listExistingMessages?: (
    conversationId: string
  ) => Promise<Array<{ seq: number; meta?: Record<string, unknown> | null }>>
  /** Appends a sanitized message back into `conversation_messages` and returns its assigned seq. */
  appendConversationMessage?: (
    conversationId: string,
    message: {
      role: 'user' | 'assistant'
      content: string
      meta?: Record<string, unknown>
    }
  ) => Promise<{ seq: number }>
  /** Persists updated `syncedThroughMessageSeq` watermark on `local_ai_cli_sessions`. */
  updateSyncedWatermark?: (
    conversationId: string,
    provider: LocalAiCliProviderId,
    syncedThroughMessageSeq: number
  ) => Promise<void>
  /** Clears the `handed_off` state on the orchestration control plane. */
  clearSessionHandedOff?: (conversationId: string) => Promise<void>
}

async function defaultGetPersistedSession(
  conversationId: string,
  provider: LocalAiCliProviderId
): Promise<{ nativeSessionId: string; projectRoot: string } | null> {
  try {
    const mod =
      (await import('../../local-ai-cli/session-store')) as typeof import('../../local-ai-cli/session-store') & {
        getExternalCliSessionForConversation?: (
          conversationId: string,
          provider?: LocalAiCliProviderId
        ) => Promise<{
          provider: LocalAiCliProviderId
          projectRoot: string
          nativeSessionId: string
        } | null>
      }
    const row =
      typeof mod.getExternalCliSessionForConversation === 'function'
        ? await mod.getExternalCliSessionForConversation(conversationId, provider)
        : await mod.getLocalAiCliSessionForConversation(conversationId)
    if (!row || row.provider !== provider || !row.nativeSessionId) return null
    return {
      nativeSessionId: row.nativeSessionId,
      projectRoot: row.projectRoot
    }
  } catch {
    return null
  }
}

async function defaultLaunchExternalCliTerminal(
  request: HerdrLaunchExternalCliRequest
): Promise<HerdrLaunchExternalCliResult> {
  const mod = (await import('../../herdr-core')) as {
    herdrCoreModule?: {
      launchExternalCliTerminal?: (
        req: HerdrLaunchExternalCliRequest
      ) => Promise<HerdrLaunchExternalCliResult>
    }
    launchExternalCliTerminal?: (
      req: HerdrLaunchExternalCliRequest
    ) => Promise<HerdrLaunchExternalCliResult>
  }
  if (typeof mod.herdrCoreModule?.launchExternalCliTerminal === 'function') {
    return await mod.herdrCoreModule.launchExternalCliTerminal(request)
  }
  if (typeof mod.launchExternalCliTerminal === 'function') {
    return await mod.launchExternalCliTerminal(request)
  }
  throw new Error('HERDR_TERMINAL_LAUNCHER_UNAVAILABLE')
}

function toHerdrLaunchableKind(kind: CliRuntimeKind): HerdrLaunchableCliKind {
  if (kind === 'antigravity') {
    throw new Error(
      'EXTERNAL_CLI_HANDOFF_UNSUPPORTED: Terminal handoff is not supported for antigravity'
    )
  }
  return kind
}

/**
 * Orca-style Mutual-Exclusion Handoff Service:
 * Atomically tears down the headless ACP / stream-json / app-server session for a conversation
 * BEFORE spawning the interactive CLI inside Herdr (or local node-pty fallback), preventing
 * concurrent writes to the same native JSONL session file.
 */
export class ExternalCliHandoffService {
  private readonly inFlight = new Map<string, Promise<WorkspaceHandoffToTerminalResult>>()
  private readonly getPersistedSession: NonNullable<ExternalCliHandoffDeps['getPersistedSession']>
  private readonly launchExternalCliTerminal: NonNullable<
    ExternalCliHandoffDeps['launchExternalCliTerminal']
  >

  constructor(private readonly deps: ExternalCliHandoffDeps) {
    this.getPersistedSession = deps.getPersistedSession ?? defaultGetPersistedSession
    this.launchExternalCliTerminal =
      deps.launchExternalCliTerminal ?? defaultLaunchExternalCliTerminal
  }

  async handoffToTerminal(
    request: ExternalCliHandoffRequest
  ): Promise<WorkspaceHandoffToTerminalResult> {
    const existing = this.inFlight.get(request.conversationId)
    if (existing) return existing

    const operation = this.performHandoff(request).finally(() => {
      if (this.inFlight.get(request.conversationId) === operation) {
        this.inFlight.delete(request.conversationId)
      }
    })
    this.inFlight.set(request.conversationId, operation)
    return operation
  }

  private async performHandoff(
    request: ExternalCliHandoffRequest
  ): Promise<WorkspaceHandoffToTerminalResult> {
    const launchKind = toHerdrLaunchableKind(request.kind)

    // 1. Mutual exclusion: atomically cancel active run and close headless session first.
    const closed = await this.deps.closeConversationSession(request.conversationId, request.kind)

    // 2. Resolve nativeSessionId and effectiveCwd (worktree > persisted > workspace root).
    let nativeSessionId = closed?.nativeSessionId?.trim() || undefined
    let effectiveCwd = closed?.cwd?.trim() || request.cwd

    if (!nativeSessionId) {
      const persisted = await this.getPersistedSession(
        request.conversationId,
        localAiCliProviderForKind(request.kind)
      )
      if (persisted?.nativeSessionId) {
        nativeSessionId = persisted.nativeSessionId
        if (!closed?.cwd && persisted.projectRoot) {
          effectiveCwd = persisted.projectRoot
        }
      }
    }

    // 3. Delegate to herdr-core (with automatic local node-pty fallback when disconnected).
    const launched = await this.launchExternalCliTerminal({
      kind: launchKind,
      cwd: effectiveCwd,
      ...(nativeSessionId ? { nativeSessionId } : {}),
      conversationId: request.conversationId,
      ...(request.title?.trim() ? { title: request.title.trim() } : {}),
      ...(typeof request.cols === 'number' && request.cols > 0 ? { cols: request.cols } : {}),
      ...(typeof request.rows === 'number' && request.rows > 0 ? { rows: request.rows } : {})
    })

    const resolvedNativeSessionId = launched.nativeSessionId ?? nativeSessionId
    return {
      address: launched.address,
      mode: launched.mode,
      kind: request.kind,
      cwd: launched.cwd || effectiveCwd,
      ...(resolvedNativeSessionId ? { nativeSessionId: resolvedNativeSessionId } : {})
    }
  }

  /**
   * Bidirectional Terminal Reclaim (L014):
   * Verifies the Herdr PTY released the session (or forces close when `force: true`),
   * parses incremental post-handoff native transcript entries, scrubs secrets, appends
   * idempotently to `conversation_messages`, advances `syncedThroughMessageSeq`, and
   * clears `handed_off` state.
   */
  async reclaimFromTerminal(
    request: ReclaimFromTerminalRequest
  ): Promise<ReclaimFromTerminalResult> {
    const provider = localAiCliProviderForKind(request.kind)
    const terminalActive = Boolean(
      await this.deps.isTerminalSessionActive?.(request.conversationId)
    )
    if (terminalActive) {
      if (request.force !== true) {
        throw new Error(
          'EXTERNAL_CLI_TERMINAL_STILL_ACTIVE: Terminal session is still running; exit it or pass force: true to reclaim safely'
        )
      }
      await this.deps.closeTerminalSession?.(request.conversationId)
    }

    const persisted = await this.getPersistedSession(request.conversationId, provider)
    const existingMessages = (await this.deps.listExistingMessages?.(request.conversationId)) ?? []
    const existingExternalIds = new Set<string>()
    let maxSeq: number | null =
      typeof persisted?.syncedThroughMessageSeq === 'number'
        ? persisted.syncedThroughMessageSeq
        : null

    for (const msg of existingMessages) {
      if (maxSeq === null || msg.seq > maxSeq) maxSeq = msg.seq
      const extId = msg.meta?.terminalReclaimExternalId
      if (typeof extId === 'string' && extId.length > 0) {
        existingExternalIds.add(extId)
      }
    }

    const rawDeltas = this.deps.readDeltaMessages
      ? await this.deps.readDeltaMessages({
          conversationId: request.conversationId,
          kind: request.kind,
          nativeSessionId: persisted?.nativeSessionId,
          nativeSessionFile: request.nativeSessionFile,
          afterExternalIds: existingExternalIds
        })
      : request.nativeSessionFile
        ? await parseJsonlDeltaMessages(request.nativeSessionFile, existingExternalIds)
        : []

    let importedMessages = 0
    const secrets = request.secrets ?? []
    for (let idx = 0; idx < rawDeltas.length; idx += 1) {
      const entry = rawDeltas[idx]!
      const extId =
        entry.externalId?.trim() || `jsonl:${idx}:${entry.role}:${entry.content.slice(0, 32)}`
      if (existingExternalIds.has(extId)) continue
      const sanitized = redactOrchestrationText(entry.content, secrets).text.trim()
      if (!sanitized) continue
      if (this.deps.appendConversationMessage) {
        const appended = await this.deps.appendConversationMessage(request.conversationId, {
          role: entry.role,
          content: sanitized,
          meta: {
            terminalReclaimExternalId: extId,
            terminalReclaimKind: request.kind,
            ...(persisted?.nativeSessionId ? { nativeSessionId: persisted.nativeSessionId } : {})
          }
        })
        maxSeq = maxSeq === null ? appended.seq : Math.max(maxSeq, appended.seq)
      }
      existingExternalIds.add(extId)
      importedMessages += 1
    }

    if (maxSeq !== null && this.deps.updateSyncedWatermark) {
      await this.deps.updateSyncedWatermark(request.conversationId, provider, maxSeq)
    }
    await this.deps.clearSessionHandedOff?.(request.conversationId)

    return {
      conversationId: request.conversationId,
      reclaimed: true,
      importedMessages,
      syncedThroughMessageSeq: maxSeq
    }
  }
}

async function parseJsonlDeltaMessages(
  filePath: string,
  alreadyImportedIds: ReadonlySet<string>
): Promise<TerminalDeltaMessage[]> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return []
  }
  const out: TerminalDeltaMessage[] = []
  const lines = raw.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim()
    if (!line) continue
    try {
      const rec = JSON.parse(line) as Record<string, unknown>
      const id =
        (typeof rec.id === 'string' && rec.id.trim()) ||
        (typeof rec.uuid === 'string' && rec.uuid.trim()) ||
        `line:${i}`
      if (alreadyImportedIds.has(id)) continue
      const rawRole =
        (typeof rec.role === 'string' ? rec.role : undefined) ??
        (typeof (rec.message as Record<string, unknown> | undefined)?.role === 'string'
          ? String((rec.message as Record<string, unknown>).role)
          : undefined) ??
        (rec.type === 'user' || rec.type === 'assistant' ? String(rec.type) : undefined)
      if (rawRole !== 'user' && rawRole !== 'assistant') continue
      const contentField =
        rec.content ?? (rec.message as Record<string, unknown> | undefined)?.content
      let text = ''
      if (typeof contentField === 'string') {
        text = contentField
      } else if (Array.isArray(contentField)) {
        text = contentField
          .map((block) =>
            block &&
            typeof block === 'object' &&
            typeof (block as { text?: unknown }).text === 'string'
              ? String((block as { text: string }).text)
              : ''
          )
          .filter(Boolean)
          .join('\n')
      }
      if (!text.trim()) continue
      out.push({
        externalId: id,
        role: rawRole,
        content: text
      })
    } catch {
      // Skip malformed/non-JSON lines in native transcript.
    }
  }
  return out
}
