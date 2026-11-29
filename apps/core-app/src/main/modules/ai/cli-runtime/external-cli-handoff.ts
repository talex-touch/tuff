import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import type { WorkspaceHandoffToTerminalResult } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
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

export interface ExternalCliHandoffDeps {
  closeConversationSession: (
    conversationId: string,
    kind?: CliRuntimeKind
  ) => Promise<ClosedCliConversationSession | null>
  getPersistedSession?: (
    conversationId: string,
    provider: LocalAiCliProviderId
  ) => Promise<{ nativeSessionId: string; projectRoot: string } | null>
  launchExternalCliTerminal?: (
    request: HerdrLaunchExternalCliRequest
  ) => Promise<HerdrLaunchExternalCliResult>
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
}
