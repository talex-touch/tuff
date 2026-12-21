import { randomUUID } from 'node:crypto'
import {
  encodePairingUri,
  formatKeyFingerprint,
  generateCompanionKeyPair,
  type CompanionInboxItem,
  type CompanionSessionSummary,
  type CompanionStreamEvent,
  type PairingPayload
} from '@talex-touch/utils/remote-companion'
import { startCompanionServer, type CompanionServerHandle } from '../companion-server'
import type { RemoteCompanionSessionAdapter } from '../session-adapter'

export const TEST_LEAD_SESSION_ID = 'sess-test-lead'
export const TEST_WORKER_SESSION_ID = 'sess-test-worker'
export const TEST_INBOX_APPROVAL_ID = 'inbox-test-approval'
export const TEST_INBOX_QUESTION_ID = 'inbox-test-question'
export const TEST_INBOX_SECRET_VAULT_ID = 'inbox-test-secret-vault'

export interface TestCompanionHostOptions {
  port?: number
  hostId?: string
  hostName?: string
  streamChunkDelayMs?: number
}

export interface TestCompanionAdapterHandle extends RemoteCompanionSessionAdapter {
  dispose(): void
}

export interface TestCompanionHost {
  server: CompanionServerHandle
  pairing: PairingPayload
  pairingUri: string
  keyFingerprint: string
  adapter: TestCompanionAdapterHandle
}

interface StoredMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
}

export function createTestCompanionAdapter(
  emit: (
    sessionId: string,
    type: CompanionStreamEvent['type'],
    payload: Record<string, unknown>
  ) => void,
  options: { streamChunkDelayMs?: number } = {}
): TestCompanionAdapterHandle {
  const chunkDelayMs = Math.max(0, options.streamChunkDelayMs ?? 0)
  const now = Date.now()
  const activeTimers = new Map<
    string,
    { timers: ReturnType<typeof setTimeout>[]; messageId: string }
  >()

  const sessions: CompanionSessionSummary[] = [
    {
      id: TEST_LEAD_SESSION_ID,
      title: 'Lead Orchestration Session',
      role: 'lead',
      executorProfileId: 'default-pi',
      executorKind: 'pi',
      status: 'working',
      worktreeBranch: 'main',
      projectName: 'tuff-workspace',
      updatedAt: now - 5_000,
      unreadInboxCount: 1
    },
    {
      id: TEST_WORKER_SESSION_ID,
      title: 'Worker Session',
      role: 'worker',
      executorProfileId: 'profile:cli:claude',
      executorKind: 'claude',
      status: 'waiting_human',
      parentSessionId: TEST_LEAD_SESSION_ID,
      worktreeBranch: 'task/feat/worker',
      projectName: 'tuff-workspace',
      updatedAt: now - 10_000,
      unreadInboxCount: 2
    }
  ]

  const messagesBySession: Record<string, StoredMessage[]> = {
    [TEST_LEAD_SESSION_ID]: [
      {
        id: 'msg-lead-seed-1',
        sessionId: TEST_LEAD_SESSION_ID,
        role: 'user',
        content: 'Inspect orchestration status',
        createdAt: now - 20_000
      },
      {
        id: 'msg-lead-seed-2',
        sessionId: TEST_LEAD_SESSION_ID,
        role: 'assistant',
        content: 'Connected over E2EE.',
        createdAt: now - 15_000
      }
    ],
    [TEST_WORKER_SESSION_ID]: [
      {
        id: 'msg-worker-seed-1',
        sessionId: TEST_WORKER_SESSION_ID,
        role: 'assistant',
        content: 'Waiting on Human Inbox confirmation.',
        createdAt: now - 12_000
      }
    ]
  }

  const inbox: CompanionInboxItem[] = [
    {
      id: TEST_INBOX_APPROVAL_ID,
      sessionId: TEST_WORKER_SESSION_ID,
      sessionTitle: 'Worker Session',
      kind: 'permission_approval',
      status: 'pending',
      title: 'Permission approval',
      summary: 'Run verification tests',
      command: 'shell.exec',
      riskLevel: 'high',
      desktopOnly: false,
      createdAt: now - 8_000
    },
    {
      id: TEST_INBOX_QUESTION_ID,
      sessionId: TEST_WORKER_SESSION_ID,
      sessionTitle: 'Worker Session',
      kind: 'human_question',
      status: 'pending',
      title: 'Human question',
      summary: 'Select cache eviction policy',
      options: [
        { id: 'LRU', label: 'LRU' },
        { id: 'ARC', label: 'ARC' }
      ],
      desktopOnly: false,
      createdAt: now - 6_000
    },
    {
      id: TEST_INBOX_SECRET_VAULT_ID,
      sessionId: TEST_LEAD_SESSION_ID,
      sessionTitle: 'Lead Orchestration Session',
      kind: 'secret_vault_handoff',
      status: 'pending',
      title: 'Secret Vault Approval (Desktop Only)',
      summary: 'Approve this credential request directly in Tuff Desktop.',
      desktopOnly: true,
      createdAt: now - 4_000
    }
  ]

  const cancelActiveStream = (
    sessionId: string,
    steered: boolean,
    steerDirective?: string
  ): void => {
    const active = activeTimers.get(sessionId)
    if (!active) return
    for (const timer of active.timers) clearTimeout(timer)
    activeTimers.delete(sessionId)
    emit(sessionId, 'message_complete', {
      messageId: active.messageId,
      role: 'assistant',
      content: 'Interrupted',
      text: 'Interrupted',
      steered,
      ...(steerDirective ? { steerDirective } : {}),
      cancelled: !steered
    })
  }

  const streamReply = (sessionId: string, text: string, mode?: string): void => {
    const messageId = `msg-${randomUUID().slice(0, 8)}`
    const steps: Array<() => void> = [
      () => emit(sessionId, 'status_change', { status: 'working', ...(mode ? { mode } : {}) }),
      () => emit(sessionId, 'thinking_delta', { messageId, delta: 'Analyzing request…' }),
      () =>
        emit(sessionId, 'message_delta', {
          messageId,
          role: 'assistant',
          delta: text,
          text
        }),
      () => {
        activeTimers.delete(sessionId)
        const msg: StoredMessage = {
          id: messageId,
          sessionId,
          role: 'assistant',
          content: text,
          createdAt: Date.now()
        }
        messagesBySession[sessionId] = [...(messagesBySession[sessionId] ?? []), msg]
        emit(sessionId, 'message_complete', {
          messageId,
          role: 'assistant',
          content: text,
          text
        })
        emit(sessionId, 'status_change', { status: 'idle' })
      }
    ]

    if (chunkDelayMs === 0) {
      for (const step of steps) step()
      return
    }

    const timers: ReturnType<typeof setTimeout>[] = []
    activeTimers.set(sessionId, { timers, messageId })
    steps.forEach((step, idx) => {
      timers.push(setTimeout(step, chunkDelayMs * (idx + 1)))
    })
  }

  return {
    async listSessions() {
      return sessions.map((session) => ({ ...session }))
    },
    async readSession(sessionId) {
      const session = sessions.find((entry) => entry.id === sessionId)
      if (!session) throw new Error('SESSION_NOT_FOUND')
      return {
        sessionId,
        session: { ...session },
        messages: [...(messagesBySession[sessionId] ?? [])]
      }
    },
    async sendSession(sessionId, message, mode) {
      const session = sessions.find((entry) => entry.id === sessionId)
      if (!session) throw new Error('SESSION_NOT_FOUND')
      if (mode === 'steer') cancelActiveStream(sessionId, true, message)
      const userMessage: StoredMessage = {
        id: `user-${randomUUID().slice(0, 8)}`,
        sessionId,
        role: 'user',
        content: message,
        createdAt: Date.now()
      }
      messagesBySession[sessionId] = [...(messagesBySession[sessionId] ?? []), userMessage]
      streamReply(sessionId, `Ack (${mode}): ${message}`, mode)
      return { accepted: true, sessionId, mode, userMessage }
    },
    async createSession(input) {
      const created: CompanionSessionSummary = {
        id: `sess-${randomUUID().slice(0, 8)}`,
        title: input.title,
        role: 'peer',
        executorProfileId: input.executorProfileId ?? 'default-pi',
        executorKind: 'pi',
        status: 'idle',
        ...(input.branch ? { worktreeBranch: input.branch } : {}),
        updatedAt: Date.now(),
        unreadInboxCount: 0
      }
      sessions.unshift(created)
      messagesBySession[created.id] = []
      return { sessionId: created.id, session: created }
    },
    async cancelSession(sessionId) {
      cancelActiveStream(sessionId, false)
      emit(sessionId, 'status_change', { status: 'idle' })
      return { sessionId, cancelled: true }
    },
    async listInbox(filter) {
      return inbox
        .filter((item) => (!filter?.sessionId ? true : item.sessionId === filter.sessionId))
        .filter((item) => (!filter?.status ? true : item.status === filter.status))
        .map((item) => ({ ...item }))
    },
    async resolveInbox(input) {
      const target = inbox.find((item) => item.id === input.inboxItemId)
      if (!target) throw new Error('INBOX_ITEM_NOT_FOUND')
      if (target.kind === 'secret_vault_handoff' || target.desktopOnly === true) {
        throw new Error('DESKTOP_ONLY_SECRET_VAULT')
      }
      target.status = 'answered'
      emit(target.sessionId, 'inbox_resolved', {
        inboxItemId: target.id,
        item: { ...target }
      })
      if (target.kind === 'human_question') {
        const answer = input.selectedOptions?.[0] ?? input.text ?? 'answered'
        streamReply(target.sessionId, `Resumed after answer: ${answer}`)
      }
      return { ...target }
    },
    async quickCapture(content, title) {
      return {
        id: `note-${randomUUID().slice(0, 8)}`,
        title: title ?? 'Mobile capture',
        content,
        createdAt: Date.now()
      }
    },
    dispose() {
      for (const entry of activeTimers.values()) {
        for (const timer of entry.timers) clearTimeout(timer)
      }
      activeTimers.clear()
    }
  }
}

export async function startTestCompanionHost(
  options: TestCompanionHostOptions = {}
): Promise<TestCompanionHost> {
  const hostKeyPair = await generateCompanionKeyPair()
  const roomId = `room-${randomUUID().slice(0, 8)}`
  const pairingCode = '482913'
  const expiresAt = Date.now() + 10 * 60 * 1000
  let server!: CompanionServerHandle
  const adapter = createTestCompanionAdapter(
    (sessionId, type, payload) => server.publish(sessionId, type, payload),
    { streamChunkDelayMs: options.streamChunkDelayMs ?? 0 }
  )
  server = await startCompanionServer({
    hostId: options.hostId ?? 'test-desktop-host',
    hostName: options.hostName ?? 'Test Tuff Desktop',
    platform: 'darwin',
    hostKeyPair,
    adapter,
    port: options.port ?? 0,
    bindAddress: '127.0.0.1',
    advertisedHost: '127.0.0.1',
    pairing: { roomId, pairingCode, expiresAt }
  })
  const origClose = server.close.bind(server)
  const wrappedServer: CompanionServerHandle = {
    ...server,
    async close() {
      adapter.dispose()
      await origClose()
    }
  }
  const pairing: PairingPayload = {
    v: 1,
    hostId: options.hostId ?? 'test-desktop-host',
    hostName: options.hostName ?? 'Test Tuff Desktop',
    platform: 'darwin',
    lanUrl: server.url,
    roomId,
    hostPublicKeyB64: hostKeyPair.publicKeyB64,
    pairingCode,
    expiresAt
  }
  return {
    server: wrappedServer,
    pairing,
    pairingUri: encodePairingUri(pairing),
    keyFingerprint: formatKeyFingerprint(hostKeyPair.publicKeyB64),
    adapter
  }
}
