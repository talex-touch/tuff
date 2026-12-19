import { randomUUID } from 'node:crypto'
import {
  encodePairingUri,
  generateCompanionKeyPair,
  type CompanionInboxItem,
  type CompanionSessionSummary,
  type PairingPayload
} from '@talex-touch/utils/remote-companion'
import { startCompanionServer, type CompanionServerHandle } from './companion-server'
import type { RemoteCompanionSessionAdapter } from './session-adapter'

export interface DemoHost {
  server: CompanionServerHandle
  pairing: PairingPayload
  adapter: RemoteCompanionSessionAdapter
}

export function createDemoHostAdapter(
  emit: (
    sessionId: string,
    type:
      | 'message_delta'
      | 'message_complete'
      | 'diff_summary'
      | 'status_change'
      | 'inbox_created'
      | 'inbox_resolved',
    payload: Record<string, unknown>
  ) => void
): RemoteCompanionSessionAdapter {
  const sessionId = 'demo-session'
  const sessions: CompanionSessionSummary[] = [
    {
      id: sessionId,
      title: 'Loopback demo session',
      role: 'lead',
      executorProfileId: 'default-pi',
      executorKind: 'pi',
      status: 'idle',
      projectName: 'tuff-mobile-companion-demo',
      updatedAt: Date.now(),
      lastMessagePreview: 'Ready for a mobile command',
      unreadInboxCount: 1
    }
  ]
  const inbox: CompanionInboxItem[] = [
    {
      id: 'demo-inbox-approval',
      sessionId,
      sessionTitle: sessions[0].title,
      kind: 'permission_approval',
      status: 'pending',
      title: 'Permission approval',
      summary: 'Allow the demo session to write a sample file',
      command: 'write demo-output.txt',
      cwd: '/tmp/tuff-mobile-companion-demo',
      riskLevel: 'medium',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'deny', label: 'Deny' }
      ],
      createdAt: Date.now(),
      desktopOnly: true
    }
  ]
  const messageLog: string[] = []
  return {
    async listSessions() {
      return sessions.map((session) => ({ ...session }))
    },
    async readSession(id) {
      if (id !== sessionId) throw new Error('SESSION_NOT_FOUND')
      return {
        sessionId: id,
        content: messageLog.join('\n'),
        nextCursor: null,
        truncated: false,
        totalChars: messageLog.join('\n').length
      }
    },
    async sendSession(id, message, mode) {
      if (id !== sessionId) throw new Error('SESSION_NOT_FOUND')
      messageLog.push(`[mobile/${mode}] ${message}`)
      sessions[0].status = mode === 'steer' ? 'working' : 'working'
      sessions[0].updatedAt = Date.now()
      sessions[0].lastMessagePreview = message
      emit(sessionId, 'status_change', { status: sessions[0].status, mode })
      emit(sessionId, 'message_delta', { role: 'assistant', text: `Demo acknowledged: ${message}` })
      emit(sessionId, 'message_complete', {
        role: 'assistant',
        text: `Demo acknowledged: ${message}`
      })
      sessions[0].status = 'idle'
      return { accepted: true, mode, sessionId: id }
    },
    async createSession(input) {
      const created = {
        ...sessions[0],
        id: `demo-${randomUUID()}`,
        title: input.title,
        status: 'idle' as const,
        unreadInboxCount: 0
      }
      sessions.push(created)
      return { sessionId: created.id, session: created }
    },
    async cancelSession(id) {
      if (id !== sessionId) throw new Error('SESSION_NOT_FOUND')
      sessions[0].status = 'failed'
      emit(sessionId, 'status_change', { status: 'failed' })
      return { sessionId: id, cancelledTaskIds: [], cancelledRunIds: [] }
    },
    async listInbox(filter) {
      return inbox
        .filter(
          (item) =>
            (!filter?.sessionId || item.sessionId === filter.sessionId) &&
            (!filter?.status || item.status === filter.status)
        )
        .map((item) => ({ ...item }))
    },
    async resolveInbox(input) {
      if (input.inboxItemId === 'secret-vault-handoff') throw new Error('DESKTOP_ONLY_SECRET_VAULT')
      const item = inbox.find((candidate) => candidate.id === input.inboxItemId)
      if (!item) throw new Error('INBOX_ITEM_NOT_FOUND')
      item.status =
        input.approved === true || input.text || input.selectedOptions?.length
          ? 'answered'
          : 'withdrawn'
      emit(sessionId, 'inbox_resolved', { inboxItemId: item.id, status: item.status })
      return { ...item }
    },
    async quickCapture(content, title) {
      return { id: randomUUID(), title: title ?? 'Mobile capture', content }
    }
  }
}

export async function createDemoHostServer(port = 0): Promise<DemoHost> {
  const keyPair = await generateCompanionKeyPair()
  const roomId = `demo-room-${randomUUID()}`
  const pairingCode = '424242'
  const expiresAt = Date.now() + 60 * 60 * 1000
  let server: CompanionServerHandle
  const adapter = createDemoHostAdapter((sessionId, type, payload) =>
    server?.publish(sessionId, type, payload)
  )
  server = await startCompanionServer({
    hostId: 'demo-host',
    hostName: 'Tuff Loopback Demo',
    platform: 'darwin',
    hostKeyPair: keyPair,
    port,
    adapter,
    pairing: { roomId, pairingCode, expiresAt }
  })
  const pairing: PairingPayload = {
    v: 1,
    hostId: 'demo-host',
    hostName: 'Tuff Loopback Demo',
    platform: 'darwin',
    lanUrl: server.url,
    roomId,
    hostPublicKeyB64: keyPair.publicKeyB64,
    pairingCode,
    expiresAt
  }
  return { server, pairing, adapter }
}

async function runCli(): Promise<void> {
  const arg = process.argv.find((value) => value.startsWith('--port='))
  const host = await createDemoHostServer(arg ? Number(arg.slice('--port='.length)) : 43121)
  process.stdout.write(`${encodePairingUri(host.pairing)}\n${host.server.url}\n`)
}

if (import.meta.url === `file://${process.argv[1]}`) void runCli()
