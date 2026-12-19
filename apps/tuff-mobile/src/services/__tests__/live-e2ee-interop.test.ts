// @vitest-environment node
import type {
  CompanionMessage,
  CompanionSession,
  CompanionStreamEvent,
  HumanInboxItem,
  QuickCaptureNote,
} from '@/protocol/types'
import { afterEach, describe, expect, it } from 'vitest'
import { parsePairingUri } from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'
import { LiveCompanionClient } from '@/services/companion-client'
import {
  createDemoHostServer,
  DEMO_INBOX_APPROVAL_ID,
  DEMO_INBOX_QUESTION_ID,
  DEMO_INBOX_SECRET_VAULT_ID,
  type DemoHost,
} from '../../../../core-app/src/main/modules/remote-companion/demo-host-server'

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000, intervalMs = 15): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate())
      return
    await wait(intervalMs)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for E2EE stream condition`)
}

describe('Cross-Layer Real E2EE Interop (LiveCompanionClient <-> createDemoHostServer)', () => {
  let demo: DemoHost | null = null
  let client: LiveCompanionClient | null = null

  afterEach(async () => {
    client?.disconnect()
    client = null
    await demo?.server.close()
    demo = null
  })

  it('completes full E2EE lifecycle: pairing URI -> host.info -> sessions -> live steer -> afterSeq resume -> inbox -> secret vault guard -> quickCapture', async () => {
    demo = await createDemoHostServer({ port: 0, streamChunkDelayMs: 12 })

    // 1. Parse Astra's canonical tuff://pair?d=... URI
    const parsedPairing = parsePairingUri(demo.pairingUri)
    expect(parsedPairing.lanUrl).toBe(demo.server.url)
    expect(parsedPairing.roomId).toBe(demo.pairing.roomId)
    expect(parsedPairing.pairingCode).toBe(demo.pairing.pairingCode)

    // 2. Connect LiveCompanionClient over REAL WebSocket + REAL X25519/HKDF-SHA256/AES-256-GCM E2EE
    client = new LiveCompanionClient({
      payload: parsedPairing,
      allowPlainLoopback: false,
      connectTimeoutMs: 5000,
      rpcTimeoutMs: 5000,
    })

    const receivedEvents: CompanionStreamEvent[] = []
    client.onEvent(event => receivedEvents.push(event))

    const hostInfo = await client.connect()
    expect(hostInfo.hostId).toBe('demo-host')
    expect(hostInfo.transportMode).toBe('lan')
    expect(hostInfo.keyFingerprint).toBe(demo.keyFingerprint)

    // 3. sessions.list + sessions.read (concurrent over E2EE to prove send/recv serialization)
    const [sessionsRes, inboxRes] = await Promise.all([
      client.request<{ sessions: CompanionSession[], lastSeq: number }>('sessions.list'),
      client.request<{ items: HumanInboxItem[], pendingCount: number }>('inbox.list', { status: 'all' }),
    ])

    expect(sessionsRes.sessions.map(s => s.id)).toEqual(
      expect.arrayContaining(['demo-session', 'sess-worker-claude', 'sess-worker-codex']),
    )
    const claudeSession = sessionsRes.sessions.find(s => s.id === 'sess-worker-claude')
    expect(claudeSession?.executor).toBe('Claude Code')
    expect(claudeSession?.branch).toBe('task/feat/mobile-relay')
    expect(claudeSession?.status).toBe('waiting_input')

    const readRes = await client.request<{ session?: CompanionSession, messages: CompanionMessage[] }>(
      'sessions.read',
      { sessionId: 'demo-session' },
    )
    expect(readRes.messages.length).toBeGreaterThanOrEqual(2)
    expect(readRes.messages.some(m => Boolean(m.diff))).toBe(true)
    expect(readRes.messages.some(m => Boolean(m.delegations?.length))).toBe(true)

    // 4. sessions.send + live mid-turn Steer over REAL E2EE WebSocket
    await client.request('sessions.send', {
      sessionId: 'demo-session',
      message: 'Audit relay room ring buffer',
      mode: 'send',
    })

    await waitFor(() =>
      receivedEvents.some(e => e.sessionId === 'demo-session' && (e.type === 'thinking_delta' || e.type === 'message_delta')),
    )

    await client.request('sessions.send', {
      sessionId: 'demo-session',
      message: 'Focus on memory bounds first',
      mode: 'steer',
    })

    await waitFor(() =>
      receivedEvents.some(e => e.sessionId === 'demo-session' && e.type === 'message_complete' && e.payload.steered === true)
      && receivedEvents.some(
        e => e.sessionId === 'demo-session'
          && e.type === 'message_complete'
          && e.payload.steered !== true
          && String(e.payload.content ?? '').includes('Focus on memory bounds first'),
      ),
    )

    // 5. sessions.subscribe(afterSeq) replay over REAL E2EE
    const latestSeqBeforeReplay = client.getLastSeq()
    expect(latestSeqBeforeReplay).toBeGreaterThan(2)
    const replayed = await client.resumeForeground(latestSeqBeforeReplay - 2)
    expect(replayed.replayed).toBeGreaterThanOrEqual(2)
    expect(replayed.events.map(e => e.seq)).toEqual([latestSeqBeforeReplay - 1, latestSeqBeforeReplay])

    // 6. inbox.list + inbox.resolve (permission approval + worker_ask choice + DESKTOP_ONLY_SECRET_VAULT)
    expect(inboxRes.pendingCount).toBe(3)
    expect(inboxRes.items.map(i => i.kind)).toEqual(
      expect.arrayContaining(['permission_approval', 'worker_ask', 'secret_vault_handoff']),
    )

    // 6a. Approve permission_approval
    const approvalRes = await client.request<{ item: HumanInboxItem }>('inbox.resolve', {
      itemId: DEMO_INBOX_APPROVAL_ID,
      kind: 'permission_approval',
      decision: 'approve',
    })
    expect(approvalRes.item.status).toBe('resolved')

    // 6b. Answer worker_ask (LRU/LFU/ARC) -> resumes Claude with diff_summary & triggers Lead Tuffer continuation
    const choiceRes = await client.request<{ item: HumanInboxItem }>('inbox.resolve', {
      itemId: DEMO_INBOX_QUESTION_ID,
      kind: 'worker_ask',
      decision: 'answer',
      selectedOptions: ['ARC'],
      text: 'ARC',
    })
    expect(choiceRes.item.status).toBe('resolved')

    await waitFor(() =>
      receivedEvents.some(e => e.sessionId === 'sess-worker-claude' && e.type === 'diff_summary')
      && receivedEvents.some(
        e => e.sessionId === 'demo-session'
          && e.type === 'message_complete'
          && String(e.payload.content ?? '').includes('ARC'),
      ),
    )

    // 6c. Secret Vault fail-closed: client-side rejection when kind is provided
    await expect(
      client.request('inbox.resolve', {
        itemId: DEMO_INBOX_SECRET_VAULT_ID,
        kind: 'secret_vault_handoff',
        decision: 'approve',
      }),
    ).rejects.toThrowError(/DESKTOP_ONLY_SECRET_VAULT/)

    // 6d. Secret Vault fail-closed: server-side rejection over REAL E2EE even when kind is omitted
    await expect(
      client.request('inbox.resolve', {
        inboxItemId: DEMO_INBOX_SECRET_VAULT_ID,
        approved: true,
      }),
    ).rejects.toMatchObject({
      name: CompanionProtocolError.name,
      code: 'DESKTOP_ONLY_SECRET_VAULT',
    })

    // 7. notes.quickCapture over REAL E2EE
    const captureRes = await client.request<{ note: QuickCaptureNote }>('notes.quickCapture', {
      content: 'Verified real X25519 + AES-256-GCM E2EE interop end-to-end',
      tags: ['e2ee', 'mobile'],
    })
    expect(captureRes.note.synced).toBe(true)
    expect(captureRes.note.text).toBe('Verified real X25519 + AES-256-GCM E2EE interop end-to-end')
    expect(captureRes.note.id).toBeTruthy()
  })
})
