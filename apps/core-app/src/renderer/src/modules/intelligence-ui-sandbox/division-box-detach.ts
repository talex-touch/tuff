import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  buildSandboxStateKeyString,
  type SandboxStateScopeKey,
  type SandboxUiPersistentStateStore,
  sharedSandboxStateStore
} from './sandbox-state-store'

export const DIVISION_BOX_DETACH_SCHEME = 'tuff://intelligence-ui-detach'
export const DIVISION_BOX_MAX_SESSIONS = 5

export type DivisionBoxSizePreset = 'compact' | 'medium' | 'expanded'

export interface DivisionBoxDetachSession {
  sessionId: string
  url: string
  conversationId: string
  messageId: string
  toolCallId: string
  title: string
  size: DivisionBoxSizePreset
  spec: SandboxUiSpec
  stateKey: string
  createdAt: number
  lastFocusedAt: number
  state: 'active' | 'closed'
}

export interface DivisionBoxDetachOpenInput {
  conversationId: string
  messageId: string
  toolCallId: string
  title: string
  spec: SandboxUiSpec
  size?: DivisionBoxSizePreset
  /** Must originate from host renderer/main process; untrusted guest origins are denied. */
  origin: 'host' | 'guest' | 'external'
}

export interface DivisionBoxDetachTransport {
  openFloatingWindow?: (session: DivisionBoxDetachSession) => Promise<void> | void
  closeFloatingWindow?: (sessionId: string) => Promise<void> | void
  syncStateToWindow?: (sessionId: string, state: Record<string, unknown>) => Promise<void> | void
}

const SAFE_ID_RE = /^[a-zA-Z0-9._:-]{1,96}$/

export function buildDivisionBoxDetachUrl(scope: SandboxStateScopeKey): string {
  const params = new URLSearchParams({
    convId: scope.conversationId,
    msgId: scope.messageId,
    partId: scope.toolCallId
  })
  return `${DIVISION_BOX_DETACH_SCHEME}?${params.toString()}`
}

export function parseDivisionBoxDetachUrl(url: string): SandboxStateScopeKey | null {
  if (!url.startsWith(`${DIVISION_BOX_DETACH_SCHEME}?`)) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'tuff:' || parsed.hostname !== 'intelligence-ui-detach') {
      return null
    }
    const conversationId = parsed.searchParams.get('convId')?.trim() ?? ''
    const messageId = parsed.searchParams.get('msgId')?.trim() ?? ''
    const toolCallId = parsed.searchParams.get('partId')?.trim() ?? ''
    if (
      !SAFE_ID_RE.test(conversationId) ||
      !SAFE_ID_RE.test(messageId) ||
      !SAFE_ID_RE.test(toolCallId)
    ) {
      return null
    }
    return { conversationId, messageId, toolCallId }
  } catch {
    return null
  }
}

/**
 * Manages IntelligentUI floating DivisionBox detach sessions (L036):
 * - Host-only authorization gate (`origin === 'host'`).
 * - Enforces `DIVISION_BOX_MAX_SESSIONS = 5` with deterministic LRU eviction.
 * - Subscribes to `SandboxUiPersistentStateStore` for bidirectional state sync (< 100ms)
 *   between the floating DivisionBox window and the original Home conversation card.
 * - Cleans up all listeners and transport handles cleanly on close/eviction.
 */
export class DivisionBoxDetachController {
  private readonly sessions = new Map<string, DivisionBoxDetachSession>()
  private readonly unsubscribers = new Map<string, () => void>()
  private readonly stateStore: SandboxUiPersistentStateStore
  private readonly transport: DivisionBoxDetachTransport
  private readonly maxSessions: number
  private seq = 0

  constructor(options?: {
    stateStore?: SandboxUiPersistentStateStore
    transport?: DivisionBoxDetachTransport
    maxSessions?: number
  }) {
    this.stateStore = options?.stateStore ?? sharedSandboxStateStore
    this.transport = options?.transport ?? {}
    this.maxSessions = Math.max(1, options?.maxSessions ?? DIVISION_BOX_MAX_SESSIONS)
  }

  async detach(
    input: DivisionBoxDetachOpenInput
  ): Promise<
    | { ok: true; session: DivisionBoxDetachSession; evictedSessionId?: string }
    | { ok: false; errorCode: 'FORBIDDEN_ORIGIN' | 'INVALID_SCOPE'; error: string }
  > {
    if (input.origin !== 'host') {
      return {
        ok: false,
        errorCode: 'FORBIDDEN_ORIGIN',
        error: 'Only host-originated requests may detach an IntelligentUI view to DivisionBox.'
      }
    }
    if (
      !SAFE_ID_RE.test(input.conversationId) ||
      !SAFE_ID_RE.test(input.messageId) ||
      !SAFE_ID_RE.test(input.toolCallId)
    ) {
      return {
        ok: false,
        errorCode: 'INVALID_SCOPE',
        error: 'Invalid conversationId, messageId, or toolCallId for DivisionBox detach.'
      }
    }

    const scope: SandboxStateScopeKey = {
      conversationId: input.conversationId,
      messageId: input.messageId,
      toolCallId: input.toolCallId
    }
    const stateKey = buildSandboxStateKeyString(scope)

    // Reuse existing active session for the same card rather than duplicating windows
    for (const existing of this.sessions.values()) {
      if (existing.stateKey === stateKey && existing.state === 'active') {
        existing.lastFocusedAt = Date.now()
        existing.spec = input.spec
        existing.title = input.title
        return { ok: true, session: existing }
      }
    }

    let evictedSessionId: string | undefined
    if (this.sessions.size >= this.maxSessions) {
      const oldest = Array.from(this.sessions.values()).sort(
        (a, b) => a.lastFocusedAt - b.lastFocusedAt
      )[0]
      if (oldest) {
        evictedSessionId = oldest.sessionId
        await this.close(oldest.sessionId)
      }
    }

    const now = Date.now()
    const sessionId = `dbox-ui-${++this.seq}-${now.toString(36)}`
    const session: DivisionBoxDetachSession = {
      sessionId,
      url: buildDivisionBoxDetachUrl(scope),
      conversationId: input.conversationId,
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      title: input.title.trim() || input.spec.title?.trim() || 'Interactive view',
      size: input.size ?? 'medium',
      spec: input.spec,
      stateKey,
      createdAt: now,
      lastFocusedAt: now,
      state: 'active'
    }

    this.sessions.set(sessionId, session)
    const unsubscribe = this.stateStore.subscribe(stateKey, (nextState) => {
      if (this.sessions.get(sessionId)?.state !== 'active') return
      void Promise.resolve(this.transport.syncStateToWindow?.(sessionId, nextState)).catch(
        (err) => {
          void err
        }
      )
    })
    this.unsubscribers.set(sessionId, unsubscribe)

    await this.transport.openFloatingWindow?.(session)
    const initialState = this.stateStore.get(stateKey)
    if (Object.keys(initialState).length > 0) {
      await this.transport.syncStateToWindow?.(sessionId, initialState)
    }

    return {
      ok: true,
      session,
      ...(evictedSessionId ? { evictedSessionId } : {})
    }
  }

  applyStateFromFloatingWindow(sessionId: string, key: string, value: unknown): boolean {
    const session = this.sessions.get(sessionId)
    if (!session || session.state !== 'active') return false
    session.lastFocusedAt = Date.now()
    const res = this.stateStore.setKey(session.stateKey, key, value)
    return res.accepted
  }

  async close(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) return false
    session.state = 'closed'
    const unsub = this.unsubscribers.get(sessionId)
    if (unsub) {
      unsub()
      this.unsubscribers.delete(sessionId)
    }
    this.sessions.delete(sessionId)
    await this.transport.closeFloatingWindow?.(sessionId)
    return true
  }

  listActive(): DivisionBoxDetachSession[] {
    return Array.from(this.sessions.values()).filter((s) => s.state === 'active')
  }

  getActiveListenerCount(): number {
    return this.unsubscribers.size
  }

  async closeAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys())
    for (const id of ids) {
      await this.close(id)
    }
  }
}

export const sharedDivisionBoxDetachController = new DivisionBoxDetachController()
