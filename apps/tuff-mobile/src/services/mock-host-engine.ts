import type {
  CompanionHostInfo,
  CompanionMessage,
  CompanionRpcMethod,
  CompanionSession,
  CompanionStreamEvent,
  DiffSummaryPayload,
  HumanInboxItem,
  InboxResolveParams,
  MessageAttachment,
  MessageVoiceClip,
  QuickCaptureNote,
  SendMessageMode,
  SessionExecutor,
} from '@/protocol/types'
import { CompanionProtocolError } from '@/protocol/types'

export type StreamEventListener = (event: CompanionStreamEvent) => void

export interface MockHostOptions {
  /** Override streaming chunk delay (ms) for deterministic fast tests. */
  streamChunkDelayMs?: number
}

const LEAD_SESSION_ID = 'sess-lead-tuffer'
const CLAUDE_SESSION_ID = 'sess-worker-claude'
const CODEX_SESSION_ID = 'sess-worker-codex'
const RECENT_SESSION_ID = 'sess-recent-notes'

const LEAD_DIFF_CARD: DiffSummaryPayload = {
  id: 'diff-relay-01',
  title: 'Companion E2EE Relay + Mobile Viewport Sync',
  branch: 'task/feat/mobile-relay',
  additions: 48,
  deletions: 12,
  files: [
    {
      path: 'apps/tuff-mobile/src/services/companion-client.ts',
      additions: 24,
      deletions: 6,
      status: 'modified',
      lines: [
        { type: 'hunk', content: '@@ -84,9 +84,15 @@ export class LiveCompanionClient {' },
        { type: 'context', oldLine: 84, newLine: 84, content: '  async resumeForeground(): Promise<void> {' },
        { type: 'del', oldLine: 85, content: '    if (!this.ws) return' },
        { type: 'del', oldLine: 86, content: '    await this.request("sessions.list")' },
        { type: 'add', newLine: 85, content: '    if (this.state !== "connected") {' },
        { type: 'add', newLine: 86, content: '      await this.reconnectWithFailover()' },
        { type: 'add', newLine: 87, content: '    }' },
        { type: 'add', newLine: 88, content: '    await this.request("sessions.subscribe", { afterSeq: this.lastSeq })' },
        { type: 'context', oldLine: 87, newLine: 89, content: '  }' },
      ],
    },
    {
      path: 'apps/nexus-api/src/routes/companion-relay.ts',
      additions: 16,
      deletions: 4,
      status: 'modified',
      lines: [
        { type: 'hunk', content: '@@ -38,6 +38,12 @@ export function forwardCipherFrame(room, frame) {' },
        { type: 'del', oldLine: 39, content: '  room.ringBuffer.push(frame)' },
        { type: 'add', newLine: 39, content: '  if (room.ringBuffer.size >= MAX_ROOM_FRAMES) {' },
        { type: 'add', newLine: 40, content: '    room.evictOldest(room.policy)' },
        { type: 'add', newLine: 41, content: '  }' },
        { type: 'add', newLine: 42, content: '  room.ringBuffer.set(frame.seq, frame)' },
      ],
    },
    {
      path: 'apps/tuff-mobile/src/composables/useMobileViewport.ts',
      additions: 8,
      deletions: 2,
      status: 'added',
      lines: [
        { type: 'hunk', content: '@@ -1,4 +1,10 @@' },
        { type: 'add', newLine: 1, content: 'export function applyKeyboardHeight(vv: VisualViewport) {' },
        { type: 'add', newLine: 2, content: '  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)' },
        { type: 'add', newLine: 3, content: '  document.documentElement.style.setProperty("--tx-kb-height", String(Math.round(kb)) + "px")' },
        { type: 'add', newLine: 4, content: '}' },
      ],
    },
  ],
}

const CODEX_DIFF_CARD: DiffSummaryPayload = {
  id: 'diff-codex-e2ee',
  title: 'Anti-Replay Monotonic Sequence Guard',
  branch: 'review/e2ee-frame',
  additions: 19,
  deletions: 3,
  files: [
    {
      path: 'apps/tuff-mobile/src/services/e2ee.ts',
      additions: 19,
      deletions: 3,
      status: 'modified',
      lines: [
        { type: 'hunk', content: '@@ -142,6 +142,12 @@ export class CompanionE2EESession {' },
        { type: 'del', oldLine: 143, content: '    if (frame.seq < this.lastRecvSeq) throw new Error("replay")' },
        { type: 'add', newLine: 143, content: '    if (!Number.isInteger(frame.seq) || frame.seq <= this.lastRecvSeq) {' },
        { type: 'add', newLine: 144, content: '      throw new CompanionProtocolError("REPLAY_DETECTED", "seq=" + frame.seq)' },
        { type: 'add', newLine: 145, content: '    }' },
        { type: 'context', oldLine: 144, newLine: 146, content: '    const aad = new TextEncoder().encode("v1:" + frame.sender + ":" + frame.seq)' },
      ],
    },
  ],
}

function createInitialHostInfo(): CompanionHostInfo {
  return {
    hostId: 'host-mbp-m4max-demo',
    hostName: 'MacBook Pro · M4 Max',
    platform: 'macos',
    appVersion: '2.4.17-beta.7',
    protocolVersion: 1,
    transportMode: 'demo',
    keyFingerprint: '7F3A · C91E · 4B02 · 8D14',
    lanUrl: 'ws://192.168.1.42:47921',
    relayUrl: 'wss://relay.tuff.tagzxia.com/api/v1/companion/relay/demo-room-01',
    roomId: 'demo-room-01',
    latencyMs: 12,
    connectedAt: Date.now(),
  }
}

export class MockHostEngine {
  private readonly chunkDelayMs: number
  private seq = 100
  private readonly eventLog: CompanionStreamEvent[] = []
  private readonly listeners = new Set<StreamEventListener>()
  private readonly activeStreams = new Map<string, { cancelled: boolean, timers: ReturnType<typeof setTimeout>[], messageId: string }>()

  private hostInfo: CompanionHostInfo
  private sessions: CompanionSession[]
  private messagesBySession: Record<string, CompanionMessage[]>
  private inboxItems: HumanInboxItem[]
  private quickNotes: QuickCaptureNote[]

  constructor(options: MockHostOptions = {}) {
    this.chunkDelayMs = options.streamChunkDelayMs ?? 125
    const now = Date.now()
    this.hostInfo = createInitialHostInfo()

    this.sessions = [
      {
        id: LEAD_SESSION_ID,
        title: 'Tuff Mobile Companion Rollout',
        role: 'lead',
        executor: 'Pi · Lead',
        branch: 'task/feat/tuff-mobile-companion',
        worktree: 'tuff-mobile',
        status: 'running',
        summary: 'Coordinating E2EE Relay worker & Security Review',
        updatedAt: now - 15_000,
        pendingInboxCount: 0,
      },
      {
        id: CLAUDE_SESSION_ID,
        title: 'E2EE Relay Room Buffer & Eviction',
        role: 'worker',
        executor: 'Claude Code',
        branch: 'task/feat/mobile-relay',
        worktree: 'swarm-relay',
        status: 'waiting_input',
        parentSessionId: LEAD_SESSION_ID,
        summary: 'Blocked on Human Inbox decision (eviction strategy)',
        updatedAt: now - 45_000,
        pendingInboxCount: 2,
      },
      {
        id: CODEX_SESSION_ID,
        title: 'X25519 Frame & Replay Audit',
        role: 'worker',
        executor: 'Codex',
        branch: 'review/e2ee-frame',
        worktree: 'swarm-review',
        status: 'idle',
        parentSessionId: LEAD_SESSION_ID,
        summary: 'Verified AAD binding & monotonic seq checks',
        updatedAt: now - 180_000,
        pendingInboxCount: 0,
      },
      {
        id: RECENT_SESSION_ID,
        title: 'CoreBox Semantic Ranking Benchmark',
        role: 'recent',
        executor: 'Pi',
        branch: 'main',
        status: 'completed',
        summary: 'P95 query latency reduced from 38ms to 11ms',
        updatedAt: now - 3_600_000 * 3,
        pendingInboxCount: 0,
      },
    ]

    this.messagesBySession = {
      [LEAD_SESSION_ID]: [
        {
          id: 'msg-lead-1',
          sessionId: LEAD_SESSION_ID,
          role: 'user',
          content: 'Continue the Mobile Companion rollout: verify E2EE relay failover, check Claude Code’s buffer policy, and show me the current diff.',
          createdAt: now - 240_000,
        },
        {
          id: 'msg-lead-2',
          sessionId: LEAD_SESSION_ID,
          role: 'assistant',
          authorName: 'Lead Tuffer',
          executor: 'Pi · Lead',
          reasoning: 'Checking active worktrees first. Claude Code on task/feat/mobile-relay paused waiting for cache eviction policy and test-run permission. Codex already completed the X25519 anti-replay review with zero findings.',
          reasoningDurationMs: 2400,
          toolCalls: [
            {
              id: 'tc-lead-1',
              name: 'workspace.status',
              status: 'done',
              summary: '3 active worktrees · 2 workers dispatched',
              input: '{"scope":"companion","includeDiff":true}',
              output: 'lead: clean\nclaude-code: waiting_input (2 inbox items)\ncodex: audit passed (+19 -3)',
              durationMs: 140,
            },
            {
              id: 'tc-lead-2',
              name: 'companion.relay.probe',
              status: 'done',
              summary: 'LAN 12ms · Relay standby · E2EE X25519 verified',
              input: '{"roomId":"demo-room-01"}',
              output: 'lan=12ms, relay=ready, cipher=AES-256-GCM',
              durationMs: 88,
            },
          ],
          content: [
            'Everything on the desktop host is live and synced over **E2EE v1** (`X25519 + HKDF-SHA256 + AES-256-GCM`).',
            '',
            '### Orchestration Snapshot',
            '- **Claude Code** (`task/feat/mobile-relay`) implemented bounded relay frame buffering and is paused on **2 Human Inbox items** (test command approval + eviction strategy choice).',
            '- **Codex** (`review/e2ee-frame`) signed off on monotonic `seq` replay defense and AAD sender binding.',
            '- **Mobile Viewport Sync** now drives `--tx-kb-height` from `visualViewport` with automatic foreground `afterSeq` cursor resume.',
            '',
            'Tap **Inbox** below to answer Claude Code’s eviction question — I will automatically synthesize the final merge summary as soon as it resumes.',
          ].join('\n'),
          diff: LEAD_DIFF_CARD,
          delegations: [
            {
              sessionId: CLAUDE_SESSION_ID,
              executor: 'Claude Code',
              title: 'E2EE Relay Room Buffer & Eviction',
              branch: 'task/feat/mobile-relay',
              status: 'waiting_input',
              pendingInboxCount: 2,
            },
            {
              sessionId: CODEX_SESSION_ID,
              executor: 'Codex',
              title: 'X25519 Frame & Replay Audit',
              branch: 'review/e2ee-frame',
              status: 'idle',
              pendingInboxCount: 0,
            },
          ],
          createdAt: now - 160_000,
        },
      ],
      [CLAUDE_SESSION_ID]: [
        {
          id: 'msg-claude-1',
          sessionId: CLAUDE_SESSION_ID,
          role: 'user',
          content: 'Implement bounded ring-buffer storage in the Nexus E2EE relay room so disconnected mobile clients can resume via afterSeq without unbounded DO memory growth.',
          createdAt: now - 320_000,
        },
        {
          id: 'msg-claude-2',
          sessionId: CLAUDE_SESSION_ID,
          role: 'assistant',
          authorName: 'Claude Code',
          executor: 'Claude Code',
          reasoning: 'Relay Durable Objects hold encrypted frames only (zero plaintext). Under bursty reconnects, LRU is simplest and deterministic, LFU favors hot rooms, and ARC adapts automatically between recency and frequency.',
          reasoningDurationMs: 1850,
          toolCalls: [
            {
              id: 'tc-claude-1',
              name: 'fs.edit',
              status: 'done',
              summary: 'Updated apps/nexus-api/src/routes/companion-relay.ts',
              input: '{"file":"apps/nexus-api/src/routes/companion-relay.ts"}',
              output: 'Applied 16 insertions(+), 4 deletions(-)',
              durationMs: 210,
            },
          ],
          content: [
            'I drafted the bounded encrypted-frame buffer for `afterSeq` resume, and paused before finalizing two items in your **Human Inbox**:',
            '',
            '1. **Eviction Strategy**: Choose `LRU`, `LFU`, or `ARC` for relay room frame eviction.',
            '2. **Test Command Permission**: Approve running `pnpm -C apps/nexus-api exec vitest run` in this worktree.',
          ].join('\n'),
          createdAt: now - 90_000,
        },
      ],
      [CODEX_SESSION_ID]: [
        {
          id: 'msg-codex-1',
          sessionId: CODEX_SESSION_ID,
          role: 'user',
          content: 'Audit the companion E2EE framing layer for replay attacks, sender reflection, and desktop-only secret vault enforcement.',
          createdAt: now - 480_000,
        },
        {
          id: 'msg-codex-2',
          sessionId: CODEX_SESSION_ID,
          role: 'assistant',
          authorName: 'Codex',
          executor: 'Codex',
          reasoning: 'Checking frame verification path: iv is 96-bit CSPRNG, aad binds version+sender+seq, sender reflection is explicitly rejected, and secret_vault_handoff has both client and host hard blocks.',
          reasoningDurationMs: 1320,
          toolCalls: [
            {
              id: 'tc-codex-1',
              name: 'security.audit',
              status: 'done',
              summary: '0 critical · 0 high · anti-replay guard tightened',
              input: '{"targets":["e2ee.ts","companion-client.ts"]}',
              output: 'PASS: strict integer monotonic seq check + sender reflection block verified.',
              durationMs: 310,
            },
          ],
          content: [
            'Security audit **passed** with one hardening patch applied:',
            '',
            '- Enforced strict `frame.seq <= lastRecvSeq` rejection (previously `<`, which allowed duplicate sequence replay).',
            '- Confirmed `secret_vault_handoff` cannot be resolved from mobile RPC under any code path.',
          ].join('\n'),
          diff: CODEX_DIFF_CARD,
          createdAt: now - 210_000,
        },
      ],
      [RECENT_SESSION_ID]: [
        {
          id: 'msg-recent-1',
          sessionId: RECENT_SESSION_ID,
          role: 'user',
          content: 'Summarize the CoreBox semantic ranking benchmark results.',
          createdAt: now - 3_600_000 * 3 - 60_000,
        },
        {
          id: 'msg-recent-2',
          sessionId: RECENT_SESSION_ID,
          role: 'assistant',
          authorName: 'Tuff Assistant',
          executor: 'Pi',
          content: 'CoreBox P95 semantic query latency dropped from **38ms** to **11ms** across 40k indexed items with zero frame drops.',
          createdAt: now - 3_600_000 * 3,
        },
      ],
    }

    this.inboxItems = [
      {
        id: 'inbox-perm-1',
        sessionId: CLAUDE_SESSION_ID,
        sessionTitle: 'E2EE Relay Room Buffer & Eviction',
        executor: 'Claude Code',
        branch: 'task/feat/mobile-relay',
        kind: 'permission_approval',
        status: 'pending',
        title: 'Run Relay Verification Suite',
        summary: 'Claude Code wants to execute the Nexus companion relay unit tests inside the isolated worktree.',
        toolName: 'shell.exec',
        commandInput: 'nice -n 10 pnpm -C apps/nexus-api exec vitest run test/companion-relay.test.ts',
        risk: 'execute',
        createdAt: now - 72_000,
      },
      {
        id: 'inbox-ask-2',
        sessionId: CLAUDE_SESSION_ID,
        sessionTitle: 'E2EE Relay Room Buffer & Eviction',
        executor: 'Claude Code',
        branch: 'task/feat/mobile-relay',
        kind: 'worker_ask',
        status: 'pending',
        title: 'Cache eviction strategy?',
        summary: 'Select the eviction policy for bounded E2EE relay frame buffers when a mobile device stays offline.',
        question: 'Cache eviction strategy?',
        allowCustom: true,
        options: [
          {
            id: 'LRU',
            label: 'LRU',
            description: 'Least Recently Used — predictable O(1) eviction, lowest memory overhead.',
          },
          {
            id: 'LFU',
            label: 'LFU',
            description: 'Least Frequently Used — preserves hot active sessions during reconnect storms.',
          },
          {
            id: 'ARC',
            label: 'ARC',
            description: 'Adaptive Replacement Cache — self-tuning balance between recency and frequency.',
          },
        ],
        createdAt: now - 54_000,
      },
      {
        id: 'inbox-vault-3',
        sessionId: LEAD_SESSION_ID,
        sessionTitle: 'Tuff Mobile Companion Rollout',
        executor: 'Pi · Lead',
        branch: 'task/feat/tuff-mobile-companion',
        kind: 'secret_vault_handoff',
        status: 'pending',
        title: 'Cloudflare Relay Signing Key Rotation',
        summary: 'Rotating production relay signing credentials requires direct desktop Keychain authorization.',
        vaultKeyName: 'NEXUS_COMPANION_RELAY_HMAC_KEY',
        desktopOnlyReason: 'Secret Vault credentials never leave your desktop OS Keychain / DPAPI and cannot be approved or decrypted from mobile.',
        createdAt: now - 35_000,
      },
    ]

    this.quickNotes = [
      {
        id: 'note-1',
        text: 'Verify iOS WKWebView safe-area inset on iPhone 17 Pro Dynamic Island in landscape & portrait.',
        tags: ['ios', 'polish'],
        sessionId: LEAD_SESSION_ID,
        createdAt: now - 1_800_000,
        synced: true,
      },
      {
        id: 'note-2',
        text: 'Follow up with Codex on relay room TTL sweep metrics after beta cut.',
        tags: ['follow-up'],
        sessionId: CODEX_SESSION_ID,
        createdAt: now - 7_200_000,
        synced: true,
      },
    ]
  }

  onEvent(listener: StreamEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getLastSeq(): number {
    return this.seq
  }

  private emitEvent<TPayload extends Record<string, unknown>>(
    sessionId: string,
    type: CompanionStreamEvent['type'],
    payload: TPayload,
  ): CompanionStreamEvent<TPayload> {
    const event: CompanionStreamEvent<TPayload> = {
      seq: ++this.seq,
      sessionId,
      timestamp: Date.now(),
      type,
      payload,
    }
    this.eventLog.push(event)
    if (this.eventLog.length > 500)
      this.eventLog.splice(0, this.eventLog.length - 500)

    for (const listener of this.listeners)
      listener(event)

    return event
  }

  private updateSessionStatus(sessionId: string, status: CompanionSession['status'], summary?: string): void {
    const session = this.sessions.find(s => s.id === sessionId)
    if (!session)
      return
    session.status = status
    session.updatedAt = Date.now()
    if (summary)
      session.summary = summary
    this.syncSessionBadges()
    this.emitEvent(sessionId, 'status_change', {
      status,
      summary: session.summary,
      pendingInboxCount: session.pendingInboxCount ?? 0,
    })
  }

  private syncSessionBadges(): void {
    for (const session of this.sessions) {
      session.pendingInboxCount = this.inboxItems.filter(
        item => item.sessionId === session.id && item.status === 'pending',
      ).length
    }
  }

  private stopActiveStream(sessionId: string, reason: 'cancel' | 'steer', steerDirective?: string): boolean {
    const active = this.activeStreams.get(sessionId)
    if (!active)
      return false
    active.cancelled = true
    for (const t of active.timers)
      clearTimeout(t)
    this.activeStreams.delete(sessionId)

    const list = this.messagesBySession[sessionId] ?? []
    const msg = list.find(m => m.id === active.messageId)
    if (msg) {
      msg.streaming = false
      if (reason === 'steer') {
        msg.steered = true
        msg.steerDirective = steerDirective
      }
      this.emitEvent(sessionId, 'message_complete', {
        messageId: msg.id,
        content: msg.content,
        steered: reason === 'steer',
        steerDirective,
        cancelled: reason === 'cancel',
      })
    }
    return true
  }

  private streamAssistantReply(
    sessionId: string,
    opts: {
      authorName: string
      executor: SessionExecutor
      reasoning: string
      chunks: string[]
      toolCall?: { name: string, summary: string, input: string, output: string }
      diff?: DiffSummaryPayload
      onComplete?: () => void
    },
  ): string {
    const messageId = `msg-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
    const msg: CompanionMessage = {
      id: messageId,
      sessionId,
      role: 'assistant',
      authorName: opts.authorName,
      executor: opts.executor,
      content: '',
      reasoning: '',
      streaming: true,
      toolCalls: opts.toolCall
        ? [{
            id: `tc-${messageId}`,
            name: opts.toolCall.name,
            status: 'running',
            summary: opts.toolCall.summary,
            input: opts.toolCall.input,
          }]
        : undefined,
      createdAt: Date.now(),
    }

    if (!this.messagesBySession[sessionId])
      this.messagesBySession[sessionId] = []
    this.messagesBySession[sessionId]!.push(msg)

    this.updateSessionStatus(sessionId, 'streaming')

    const handle = { cancelled: false, timers: [] as ReturnType<typeof setTimeout>[], messageId }
    this.activeStreams.set(sessionId, handle)

    let cursorMs = this.chunkDelayMs

    // 1. Emit thinking delta
    const reasoningParts = opts.reasoning.split(/(?<=\s)/)
    const thinkingSlices = [
      reasoningParts.slice(0, Math.ceil(reasoningParts.length / 2)).join(''),
      reasoningParts.slice(Math.ceil(reasoningParts.length / 2)).join(''),
    ].filter(Boolean)

    for (const slice of thinkingSlices) {
      const t = setTimeout(() => {
        if (handle.cancelled)
          return
        msg.reasoning = (msg.reasoning ?? '') + slice
        this.emitEvent(sessionId, 'thinking_delta', {
          messageId,
          delta: slice,
          authorName: opts.authorName,
          executor: opts.executor,
        })
      }, cursorMs)
      handle.timers.push(t)
      cursorMs += this.chunkDelayMs
    }

    // 2. Emit tool_call + tool_result if configured
    if (opts.toolCall) {
      const toolId = `tc-${messageId}`
      const tc = opts.toolCall
      handle.timers.push(setTimeout(() => {
        if (handle.cancelled)
          return
        this.emitEvent(sessionId, 'tool_call', {
          messageId,
          toolCall: {
            id: toolId,
            name: tc.name,
            status: 'running',
            summary: tc.summary,
            input: tc.input,
          },
        })
      }, cursorMs))
      cursorMs += this.chunkDelayMs * 2

      handle.timers.push(setTimeout(() => {
        if (handle.cancelled)
          return
        const target = msg.toolCalls?.find(c => c.id === toolId)
        if (target) {
          target.status = 'done'
          target.output = tc.output
          target.durationMs = 118
        }
        this.emitEvent(sessionId, 'tool_result', {
          messageId,
          toolCallId: toolId,
          status: 'done',
          output: tc.output,
          durationMs: 118,
        })
      }, cursorMs))
      cursorMs += this.chunkDelayMs
    }

    // 3. Token-by-token message_delta streaming (~18-24 smooth token chunks for realistic ~2.5s steer window)
    const tokenChunks = opts.chunks.flatMap((chunk) => {
      const tokens = chunk.match(/\S+\s*|\n+/g)
      if (!tokens || tokens.length <= 2)
        return [chunk]
      const grouped: string[] = []
      for (let i = 0; i < tokens.length; i += 2)
        grouped.push(tokens.slice(i, i + 2).join(''))
      return grouped
    })

    for (const chunk of tokenChunks) {
      const t = setTimeout(() => {
        if (handle.cancelled)
          return
        msg.content += chunk
        this.emitEvent(sessionId, 'message_delta', {
          messageId,
          delta: chunk,
          authorName: opts.authorName,
          executor: opts.executor,
        })
      }, cursorMs)
      handle.timers.push(t)
      cursorMs += this.chunkDelayMs
    }

    // 4. Optional diff summary card
    if (opts.diff) {
      const diffPayload = opts.diff
      handle.timers.push(setTimeout(() => {
        if (handle.cancelled)
          return
        msg.diff = diffPayload
        this.emitEvent(sessionId, 'diff_summary', {
          messageId,
          diff: diffPayload,
        })
      }, cursorMs))
      cursorMs += this.chunkDelayMs
    }

    // 5. Finalize turn
    handle.timers.push(setTimeout(() => {
      if (handle.cancelled)
        return
      msg.streaming = false
      msg.reasoningDurationMs = Math.max(800, thinkingSlices.length * 420)
      this.activeStreams.delete(sessionId)
      this.emitEvent(sessionId, 'message_complete', {
        messageId,
        content: msg.content,
        reasoningDurationMs: msg.reasoningDurationMs,
      })
      this.updateSessionStatus(sessionId, 'idle')
      opts.onComplete?.()
    }, cursorMs))

    return messageId
  }

  async call<TResult = unknown>(method: CompanionRpcMethod, params: Record<string, unknown> = {}): Promise<TResult> {
    switch (method) {
      case 'host.info': {
        this.hostInfo.latencyMs = 9 + Math.floor(Math.random() * 8)
        return structuredClone(this.hostInfo) as TResult
      }

      case 'sessions.list': {
        this.syncSessionBadges()
        return {
          sessions: structuredClone(this.sessions),
          lastSeq: this.seq,
        } as TResult
      }

      case 'sessions.read': {
        const sessionId = String(params.sessionId || LEAD_SESSION_ID)
        const session = this.sessions.find(s => s.id === sessionId)
        if (!session)
          throw new CompanionProtocolError('SESSION_NOT_FOUND', `Session not found: ${sessionId}`)
        return {
          session: structuredClone(session),
          messages: structuredClone(this.messagesBySession[sessionId] ?? []),
          lastSeq: this.seq,
        } as TResult
      }

      case 'sessions.subscribe': {
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : this.seq
        const missedEvents = this.eventLog.filter(e => e.seq > afterSeq)
        return {
          subscribed: true,
          lastSeq: this.seq,
          replayed: missedEvents.length,
          events: structuredClone(missedEvents),
        } as TResult
      }

      case 'sessions.send': {
        const sessionId = String(params.sessionId || LEAD_SESSION_ID)
        const content = String(params.message ?? params.content ?? '').trim()
        const mode = (params.mode as SendMessageMode) || 'send'
        const attachments = Array.isArray(params.attachments) ? (params.attachments as MessageAttachment[]) : undefined
        const voiceClip = params.voiceClip as MessageVoiceClip | undefined

        if (!content && !voiceClip && !attachments?.length)
          throw new CompanionProtocolError('EMPTY_MESSAGE', 'Cannot send an empty message.')

        const session = this.sessions.find(s => s.id === sessionId)
        if (!session)
          throw new CompanionProtocolError('SESSION_NOT_FOUND', `Session not found: ${sessionId}`)

        if (mode === 'steer')
          this.stopActiveStream(sessionId, 'steer', content)

        const userMsg: CompanionMessage = {
          id: `msg-user-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          sessionId,
          role: 'user',
          content: content || voiceClip?.transcript || '[Voice Note]',
          steered: mode === 'steer',
          attachments,
          voiceClip,
          createdAt: Date.now(),
        }
        if (!this.messagesBySession[sessionId])
          this.messagesBySession[sessionId] = []
        this.messagesBySession[sessionId]!.push(userMsg)

        const isSteer = mode === 'steer'
        const replyChunks = isSteer
          ? [
              `Adjusted course immediately for **"${content}"**.\n\n`,
              '- Interrupted the previous draft cleanly with zero stale tool side-effects.\n',
              '- Prioritizing mobile-first E2EE telemetry and keeping desktop Secret Vault strictly air-gapped.\n',
              '- Ready for your next instruction or Inbox review.',
            ]
          : [
              `Got it — executing on **${session.title}** (${session.executor}):\n\n`,
              `1. Parsed directive: \`${content.slice(0, 72)}\`\n`,
              '2. Checked active worktree state & verified zero merge conflicts.\n',
              '3. Streamed incremental status back over E2EE channel; all invariants remain green.',
            ]

        const replyId = this.streamAssistantReply(sessionId, {
          authorName: session.role === 'lead' ? 'Lead Tuffer' : session.executor,
          executor: session.executor,
          reasoning: isSteer
            ? `Mid-turn steer received: "${content}". Re-anchoring plan immediately without discarding confirmed worktree progress.`
            : `Analyzing mobile request "${content}" against ${session.branch || 'workspace'} context and active worker status.`,
          toolCall: {
            name: isSteer ? 'orchestrator.steer' : 'workspace.inspect',
            summary: isSteer ? 'Re-anchored active turn' : 'Inspected active branch & tests',
            input: JSON.stringify({ sessionId, mode, prompt: content.slice(0, 64) }),
            output: isSteer ? 'Steer applied smoothly; resumed with updated constraints.' : 'Branch healthy · 0 blocking errors.',
          },
          chunks: replyChunks,
        })

        return {
          accepted: true,
          mode,
          userMessage: structuredClone(userMsg),
          replyMessageId: replyId,
        } as TResult
      }

      case 'sessions.create': {
        const executor = (String(params.executor || 'Pi · Lead') as SessionExecutor)
        const title = String(params.title || '').trim() || `New ${executor} Session`
        const branch = String(params.branch || '').trim() || `task/mobile-${Math.random().toString(16).slice(2, 6)}`
        const id = `sess-custom-${Date.now()}`
        const session: CompanionSession = {
          id,
          title,
          role: executor === 'Pi · Lead' ? 'lead' : 'worker',
          executor,
          branch,
          status: 'idle',
          parentSessionId: executor === 'Pi · Lead' ? undefined : LEAD_SESSION_ID,
          summary: 'Created from Tuff Mobile Companion',
          updatedAt: Date.now(),
          pendingInboxCount: 0,
        }
        this.sessions.unshift(session)
        this.messagesBySession[id] = [
          {
            id: `msg-init-${id}`,
            sessionId: id,
            role: 'assistant',
            authorName: executor,
            executor,
            content: `Session **${title}** initialized on \`${branch}\`. Send a prompt or voice instruction whenever you are ready.`,
            createdAt: Date.now(),
          },
        ]

        const prompt = String(params.initialPrompt ?? params.prompt ?? '').trim()
        if (prompt)
          await this.call('sessions.send', { sessionId: id, message: prompt, content: prompt, mode: 'send' })

        return { session: structuredClone(session) } as TResult
      }

      case 'sessions.cancel': {
        const sessionId = String(params.sessionId || LEAD_SESSION_ID)
        const cancelled = this.stopActiveStream(sessionId, 'cancel')
        this.updateSessionStatus(sessionId, 'idle', cancelled ? 'Generation stopped by user' : undefined)
        return { cancelled } as TResult
      }

      case 'inbox.list': {
        const filterStatus = params.status as 'pending' | 'resolved' | 'all' | undefined
        const items = filterStatus && filterStatus !== 'all'
          ? this.inboxItems.filter(i => i.status === filterStatus)
          : this.inboxItems
        return {
          items: structuredClone(items),
          pendingCount: this.inboxItems.filter(i => i.status === 'pending').length,
        } as TResult
      }

      case 'inbox.resolve': {
        const p = params as unknown as InboxResolveParams & { inboxItemId?: string, approved?: boolean }
        const targetId = p.itemId || p.inboxItemId || ''
        const item = this.inboxItems.find(i => i.id === targetId)
        if (!item)
          throw new CompanionProtocolError('INBOX_ITEM_NOT_FOUND', `Inbox item not found: ${targetId}`)

        // Security invariant: Secret Vault handoffs MUST NEVER be resolved on mobile.
        if (item.kind === 'secret_vault_handoff') {
          throw new CompanionProtocolError(
            'SECRET_VAULT_DESKTOP_ONLY',
            'Secret Vault handoffs are desktop-only and can never be approved or resolved on mobile.',
          )
        }

        if (item.status === 'resolved')
          return { item: structuredClone(item) } as TResult

        item.status = 'resolved'
        item.resolvedAt = Date.now()
        item.resolution = {
          decision: p.decision,
          selectedOptions: p.selectedOptions,
          text: p.text,
          remember: p.remember,
          resolvedBy: 'mobile',
        }

        this.syncSessionBadges()
        this.emitEvent(item.sessionId, 'inbox_resolved', {
          item: structuredClone(item),
        })

        // Answering Claude Code's worker_ask immediately resumes Claude AND triggers Lead Tuffer continuation!
        if (item.id === 'inbox-ask-2' && item.kind === 'worker_ask') {
          const chosen = p.selectedOptions?.[0] || p.text || 'LRU'
          this.updateSessionStatus(CLAUDE_SESSION_ID, 'running', `Resumed with ${chosen} eviction policy`)

          this.streamAssistantReply(CLAUDE_SESSION_ID, {
            authorName: 'Claude Code',
            executor: 'Claude Code',
            reasoning: `User selected "${chosen}" from Mobile Human Inbox. Applying ${chosen} eviction policy to relay room ring buffer and verifying zero dropped frames across reconnects.`,
            toolCall: {
              name: 'relay.apply_policy',
              summary: `Configured ${chosen} eviction on Durable Object buffer`,
              input: JSON.stringify({ policy: chosen, maxFrames: 512 }),
              output: `Applied ${chosen} eviction policy · 14/14 unit tests passing.`,
            },
            chunks: [
              `Resumed with **${chosen}** cache eviction policy.\n\n`,
              `- Implemented deterministic \`${chosen}\` eviction inside \`CompanionRelayRoom\` (bounded at 512 encrypted frames).\n`,
              '- Verified `afterSeq` cursor resume across simulated mobile sleep/wake cycles.\n',
              '- Handing summary back to **Lead Tuffer** now.',
            ],
            diff: {
              id: `diff-eviction-${chosen.toLowerCase()}`,
              title: `Implement ${chosen} Relay Buffer Eviction`,
              branch: 'task/feat/mobile-relay',
              additions: 22,
              deletions: 4,
              files: [
                {
                  path: 'apps/nexus-api/src/routes/companion-relay.ts',
                  additions: 22,
                  deletions: 4,
                  status: 'modified',
                  lines: [
                    { type: 'hunk', content: `@@ -52,6 +52,14 @@ export class RelayRoomBuffer { // policy: ${chosen}` },
                    { type: 'del', oldLine: 53, content: '  evictNext(): void { throw new Error("policy pending") }' },
                    { type: 'add', newLine: 53, content: `  readonly policy = "${chosen}" as const` },
                    { type: 'add', newLine: 54, content: `  evictNext(): void { this.evictBy${chosen}() }` },
                  ],
                },
              ],
            },
            onComplete: () => {
              this.streamAssistantReply(LEAD_SESSION_ID, {
                authorName: 'Lead Tuffer',
                executor: 'Pi · Lead',
                reasoning: `Claude Code completed ${chosen} eviction after mobile Inbox answer. Synthesizing updated readiness status for the user.`,
                chunks: [
                  `**Claude Code** resumed and finished the **${chosen}** relay eviction implementation!\n\n`,
                  '- Relay buffer cap (512 encrypted frames) and `afterSeq` resume are now green.\n',
                  '- Remaining desktop-only item: **Cloudflare Relay Signing Key** stays safely gated in Desktop Secret Vault.',
                ],
              })
            },
          })
        }
        else if (item.id === 'inbox-perm-1' && item.kind === 'permission_approval') {
          const allowed = p.decision === 'approve'
          this.streamAssistantReply(CLAUDE_SESSION_ID, {
            authorName: 'Claude Code',
            executor: 'Claude Code',
            reasoning: allowed
              ? 'Permission granted from mobile Inbox. Executing Nexus relay vitest suite now.'
              : 'Permission denied from mobile Inbox. Skipping shell execution and keeping diff unexecuted.',
            toolCall: allowed
              ? {
                  name: 'shell.exec',
                  summary: 'vitest run test/companion-relay.test.ts',
                  input: item.commandInput || '',
                  output: '✓ test/companion-relay.test.ts (14 tests) 312ms\nAll tests passed.',
                }
              : undefined,
            chunks: allowed
              ? [
                  'Command approved — ran `companion-relay.test.ts`.\n\n',
                  '**Result**: `14 passed (14)` in `312ms` with zero E2EE frame leaks.',
                ]
              : [
                  'Understood — **denied** shell execution. Leaving the relay patch staged for your desktop review.',
                ],
          })
        }

        return { item: structuredClone(item) } as TResult
      }

      case 'notes.quickCapture': {
        const text = String(params.content ?? params.text ?? '').trim()
        if (!text)
          throw new CompanionProtocolError('EMPTY_NOTE', 'Quick capture note text cannot be empty.')
        const tags = Array.isArray(params.tags)
          ? params.tags.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean)
          : []
        const note: QuickCaptureNote = {
          id: `note-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          text,
          tags,
          sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
          createdAt: Date.now(),
          synced: true,
        }
        this.quickNotes.unshift(note)
        return {
          note: structuredClone(note),
          notes: structuredClone(this.quickNotes),
        } as TResult
      }

      default:
        throw new CompanionProtocolError('UNKNOWN_METHOD', `Unknown companion RPC method: ${String(method)}`)
    }
  }

  getQuickNotesSnapshot(): QuickCaptureNote[] {
    return structuredClone(this.quickNotes)
  }

  dispose(): void {
    for (const [, handle] of this.activeStreams) {
      handle.cancelled = true
      for (const t of handle.timers)
        clearTimeout(t)
    }
    this.activeStreams.clear()
    this.listeners.clear()
  }
}
