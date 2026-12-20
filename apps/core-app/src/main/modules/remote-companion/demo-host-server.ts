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
import { startCompanionServer, type CompanionServerHandle } from './companion-server'
import type { RemoteCompanionSessionAdapter } from './session-adapter'

const LEAD_SESSION_ID = 'demo-session'
const CLAUDE_SESSION_ID = 'sess-worker-claude'
const CODEX_SESSION_ID = 'sess-worker-codex'
const RECENT_SESSION_ID = 'sess-recent-notes'

export const DEMO_INBOX_APPROVAL_ID = 'demo-inbox-approval'
export const DEMO_INBOX_QUESTION_ID = 'demo-inbox-question'
export const DEMO_INBOX_SECRET_VAULT_ID = 'secret-vault-handoff'

export interface DemoHostOptions {
  port?: number
  bindAddress?: string
  advertisedHost?: string
  hostName?: string
  /** Delay between streamed token chunks in ms. `0` emits synchronously for fast unit tests; ~115ms gives a ~2.2s live steer window. */
  streamChunkDelayMs?: number
}

export interface DemoHost {
  server: CompanionServerHandle
  pairing: PairingPayload
  pairingUri: string
  keyFingerprint: string
  adapter: RemoteCompanionSessionAdapter
}

interface RichSessionSummary extends CompanionSessionSummary {
  uiRole?: 'lead' | 'worker' | 'recent'
  executor: string
  branch?: string
  worktree?: string
  summary?: string
  pendingInboxCount: number
}

interface RichInboxItem extends CompanionInboxItem {
  executor: string
  branch?: string
  toolName?: string
  commandInput?: string
  risk?: 'read' | 'write' | 'execute'
  question?: string
  allowCustom?: boolean
  vaultKeyName?: string
  desktopOnlyReason?: string
  resolvedAt?: number
  resolution?: {
    decision: 'approve' | 'deny' | 'answer' | 'extend_budget'
    selectedOptions?: string[]
    text?: string
    resolvedBy: 'mobile' | 'desktop'
  }
}

interface DemoDiffSummary {
  id: string
  title: string
  branch?: string
  additions: number
  deletions: number
  files: Array<{
    path: string
    additions: number
    deletions: number
    status: 'modified' | 'added' | 'deleted'
    lines: Array<{
      type: 'context' | 'add' | 'del' | 'hunk'
      content: string
      oldLine?: number
      newLine?: number
    }>
  }>
}

interface DemoMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system'
  authorName?: string
  executor?: string
  content: string
  reasoning?: string
  reasoningDurationMs?: number
  streaming?: boolean
  steered?: boolean
  steerDirective?: string
  toolCalls?: Array<{
    id: string
    name: string
    status: 'pending' | 'running' | 'done' | 'error'
    summary?: string
    input?: string
    output?: string
    durationMs?: number
  }>
  diff?: DemoDiffSummary
  delegations?: Array<{
    sessionId: string
    executor: string
    title: string
    branch?: string
    status: string
    pendingInboxCount?: number
  }>
  createdAt: number
}

const LEAD_DIFF_CARD: DemoDiffSummary = {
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
        {
          type: 'context',
          oldLine: 84,
          newLine: 84,
          content: '  async resumeForeground(): Promise<void> {'
        },
        { type: 'del', oldLine: 85, content: '    if (!this.ws) return' },
        { type: 'del', oldLine: 86, content: '    await this.request("sessions.list")' },
        { type: 'add', newLine: 85, content: '    if (this.state !== "connected") {' },
        { type: 'add', newLine: 86, content: '      await this.reconnectWithFailover()' },
        { type: 'add', newLine: 87, content: '    }' },
        {
          type: 'add',
          newLine: 88,
          content: '    await this.request("sessions.subscribe", { afterSeq: this.lastSeq })'
        },
        { type: 'context', oldLine: 87, newLine: 89, content: '  }' }
      ]
    },
    {
      path: 'apps/nexus-api/server/utils/companionRelay.ts',
      additions: 16,
      deletions: 4,
      status: 'modified',
      lines: [
        {
          type: 'hunk',
          content: '@@ -38,6 +38,12 @@ export function forwardCipherFrame(room, frame) {'
        },
        { type: 'del', oldLine: 39, content: '  room.ringBuffer.push(frame)' },
        { type: 'add', newLine: 39, content: '  if (room.ringBuffer.size >= MAX_ROOM_FRAMES) {' },
        { type: 'add', newLine: 40, content: '    room.evictOldest(room.policy)' },
        { type: 'add', newLine: 41, content: '  }' },
        { type: 'add', newLine: 42, content: '  room.ringBuffer.set(frame.seq, frame)' }
      ]
    },
    {
      path: 'apps/tuff-mobile/src/composables/useMobileViewport.ts',
      additions: 8,
      deletions: 2,
      status: 'added',
      lines: [
        { type: 'hunk', content: '@@ -1,4 +1,10 @@' },
        {
          type: 'add',
          newLine: 1,
          content: 'export function applyKeyboardHeight(vv: VisualViewport) {'
        },
        {
          type: 'add',
          newLine: 2,
          content: '  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)'
        },
        {
          type: 'add',
          newLine: 3,
          content:
            '  document.documentElement.style.setProperty("--tx-kb-height", String(Math.round(kb)) + "px")'
        },
        { type: 'add', newLine: 4, content: '}' }
      ]
    }
  ]
}

const CODEX_DIFF_CARD: DemoDiffSummary = {
  id: 'diff-codex-e2ee',
  title: 'Anti-Replay Monotonic Sequence Guard',
  branch: 'review/e2ee-frame',
  additions: 19,
  deletions: 3,
  files: [
    {
      path: 'packages/utils/remote-companion/crypto.ts',
      additions: 19,
      deletions: 3,
      status: 'modified',
      lines: [
        { type: 'hunk', content: '@@ -169,6 +169,12 @@ export class CompanionReplayGuard {' },
        {
          type: 'del',
          oldLine: 170,
          content: '    if (seq < previous) throw new Error("COMPANION_REPLAY_REJECTED")'
        },
        {
          type: 'add',
          newLine: 170,
          content: '    if (seq <= previous) throw new Error("COMPANION_REPLAY_REJECTED")'
        },
        {
          type: 'context',
          oldLine: 171,
          newLine: 171,
          content: '    this.lastSeen.set(sender, seq)'
        }
      ]
    }
  ]
}

export interface DemoHostAdapterHandle extends RemoteCompanionSessionAdapter {
  dispose(): void
}

export function createDemoHostAdapter(
  emit: (
    sessionId: string,
    type: CompanionStreamEvent['type'],
    payload: Record<string, unknown>
  ) => void,
  options: { streamChunkDelayMs?: number } = {}
): DemoHostAdapterHandle {
  const chunkDelayMs = Math.max(0, options.streamChunkDelayMs ?? 0)
  const now = Date.now()
  const activeStreams = new Map<
    string,
    { cancelled: boolean; timers: ReturnType<typeof setTimeout>[]; messageId: string }
  >()

  const sessions: RichSessionSummary[] = [
    {
      id: LEAD_SESSION_ID,
      title: 'Tuff Mobile Companion Rollout',
      role: 'lead',
      uiRole: 'lead',
      executorProfileId: 'default-pi',
      executorKind: 'pi',
      executor: 'Pi · Lead',
      status: 'working',
      worktreeBranch: 'task/feat/tuff-mobile-companion',
      branch: 'task/feat/tuff-mobile-companion',
      projectName: 'tuff-mobile',
      worktree: 'tuff-mobile',
      updatedAt: now - 15_000,
      lastMessagePreview: 'Coordinating E2EE Relay worker & Security Review',
      summary: 'Coordinating E2EE Relay worker & Security Review',
      unreadInboxCount: 1,
      pendingInboxCount: 1
    },
    {
      id: CLAUDE_SESSION_ID,
      title: 'E2EE Relay Room Buffer & Eviction',
      role: 'worker',
      uiRole: 'worker',
      executorProfileId: 'profile:cli:claude',
      executorKind: 'claude',
      executor: 'Claude Code',
      status: 'waiting_human',
      parentSessionId: LEAD_SESSION_ID,
      worktreeBranch: 'task/feat/mobile-relay',
      branch: 'task/feat/mobile-relay',
      projectName: 'swarm-relay',
      worktree: 'swarm-relay',
      updatedAt: now - 45_000,
      lastMessagePreview: 'Blocked on Human Inbox decision (eviction strategy)',
      summary: 'Blocked on Human Inbox decision (eviction strategy)',
      unreadInboxCount: 2,
      pendingInboxCount: 2
    },
    {
      id: CODEX_SESSION_ID,
      title: 'X25519 Frame & Replay Audit',
      role: 'worker',
      uiRole: 'worker',
      executorProfileId: 'profile:cli:codex',
      executorKind: 'codex',
      executor: 'Codex',
      status: 'idle',
      parentSessionId: LEAD_SESSION_ID,
      worktreeBranch: 'review/e2ee-frame',
      branch: 'review/e2ee-frame',
      projectName: 'swarm-review',
      worktree: 'swarm-review',
      updatedAt: now - 180_000,
      lastMessagePreview: 'Verified AAD binding & monotonic seq checks',
      summary: 'Verified AAD binding & monotonic seq checks',
      unreadInboxCount: 0,
      pendingInboxCount: 0
    },
    {
      id: RECENT_SESSION_ID,
      title: 'CoreBox Semantic Ranking Benchmark',
      role: 'peer',
      uiRole: 'recent',
      executorProfileId: 'default-pi',
      executorKind: 'pi',
      executor: 'Pi',
      status: 'completed',
      worktreeBranch: 'main',
      branch: 'main',
      updatedAt: now - 3_600_000 * 3,
      lastMessagePreview: 'P95 query latency reduced from 38ms to 11ms',
      summary: 'P95 query latency reduced from 38ms to 11ms',
      unreadInboxCount: 0,
      pendingInboxCount: 0
    }
  ]

  const messagesBySession: Record<string, DemoMessage[]> = {
    [LEAD_SESSION_ID]: [
      {
        id: 'msg-lead-1',
        sessionId: LEAD_SESSION_ID,
        role: 'user',
        content:
          'Continue the Mobile Companion rollout over live E2EE: verify relay failover, check Claude Code’s buffer policy, and show me the current diff.',
        createdAt: now - 240_000
      },
      {
        id: 'msg-lead-2',
        sessionId: LEAD_SESSION_ID,
        role: 'assistant',
        authorName: 'Lead Tuffer',
        executor: 'Pi · Lead',
        reasoning:
          'Checking active worktrees over encrypted loopback host. Claude Code on task/feat/mobile-relay is paused on cache eviction policy and test-run approval. Codex completed the X25519 anti-replay audit cleanly.',
        reasoningDurationMs: 2100,
        toolCalls: [
          {
            id: 'tc-lead-1',
            name: 'workspace.status',
            status: 'done',
            summary: '3 active worktrees · 2 workers dispatched',
            input: '{"scope":"companion","includeDiff":true}',
            output:
              'lead: clean\nclaude-code: waiting_human (2 inbox items)\ncodex: audit passed (+19 -3)',
            durationMs: 132
          },
          {
            id: 'tc-lead-2',
            name: 'companion.e2ee.verify',
            status: 'done',
            summary: 'X25519 + HKDF-SHA256 + AES-256-GCM active',
            input: '{"protocol":"remote-companion/v1"}',
            output: 'handshake=hello_ack, aad=json-v1, replayGuard=monotonic',
            durationMs: 64
          }
        ],
        content: [
          'Live E2EE connection established with **Tuff Desktop** (`X25519 + HKDF-SHA256 + AES-256-GCM`).',
          '',
          '### Orchestration Snapshot',
          '- **Claude Code** (`task/feat/mobile-relay`) drafted bounded encrypted-frame buffering and is paused on **2 Human Inbox items** (test command approval + eviction strategy choice).',
          '- **Codex** (`review/e2ee-frame`) signed off on monotonic `seq` replay defense and JSON AAD sender binding.',
          '- **Secret Vault Handoff** remains strictly desktop-only — zero plaintext secrets ever cross the wire.',
          '',
          'Tap **Inbox** below to answer Claude Code’s eviction question, or type a message and hit **Steer** mid-stream.'
        ].join('\n'),
        diff: LEAD_DIFF_CARD,
        delegations: [
          {
            sessionId: CLAUDE_SESSION_ID,
            executor: 'Claude Code',
            title: 'E2EE Relay Room Buffer & Eviction',
            branch: 'task/feat/mobile-relay',
            status: 'waiting_input',
            pendingInboxCount: 2
          },
          {
            sessionId: CODEX_SESSION_ID,
            executor: 'Codex',
            title: 'X25519 Frame & Replay Audit',
            branch: 'review/e2ee-frame',
            status: 'idle',
            pendingInboxCount: 0
          }
        ],
        createdAt: now - 160_000
      }
    ],
    [CLAUDE_SESSION_ID]: [
      {
        id: 'msg-claude-1',
        sessionId: CLAUDE_SESSION_ID,
        role: 'user',
        content:
          'Implement bounded ring-buffer storage in the Nexus E2EE relay room so disconnected mobile clients can resume via afterSeq without unbounded DO memory growth.',
        createdAt: now - 320_000
      },
      {
        id: 'msg-claude-2',
        sessionId: CLAUDE_SESSION_ID,
        role: 'assistant',
        authorName: 'Claude Code',
        executor: 'Claude Code',
        reasoning:
          'Relay Durable Objects buffer opaque ciphertext only. Under reconnect bursts, LRU is deterministic, LFU favors hot rooms, and ARC adapts automatically between recency and frequency.',
        reasoningDurationMs: 1750,
        toolCalls: [
          {
            id: 'tc-claude-1',
            name: 'fs.edit',
            status: 'done',
            summary: 'Updated apps/nexus-api/server/utils/companionRelay.ts',
            input: '{"file":"apps/nexus-api/server/utils/companionRelay.ts"}',
            output: 'Applied 16 insertions(+), 4 deletions(-)',
            durationMs: 195
          }
        ],
        content: [
          'I drafted the bounded encrypted-frame buffer for `afterSeq` resume, and paused on two items in your **Human Inbox**:',
          '',
          '1. **Eviction Strategy**: Choose `LRU`, `LFU`, or `ARC` for relay room frame eviction.',
          '2. **Test Command Permission**: Approve running `pnpm -C apps/nexus-api exec vitest run test/companion-relay.test.ts`.'
        ].join('\n'),
        createdAt: now - 90_000
      }
    ],
    [CODEX_SESSION_ID]: [
      {
        id: 'msg-codex-1',
        sessionId: CODEX_SESSION_ID,
        role: 'user',
        content:
          'Audit the companion E2EE framing layer for replay attacks, sender reflection, and desktop-only secret vault enforcement.',
        createdAt: now - 480_000
      },
      {
        id: 'msg-codex-2',
        sessionId: CODEX_SESSION_ID,
        role: 'assistant',
        authorName: 'Codex',
        executor: 'Codex',
        reasoning:
          'Checking AES-256-GCM verification path: 96-bit CSPRNG IV, JSON AAD binding version+seq+sender, strict monotonic seq guard, and dual-sided secret_vault_handoff rejection.',
        reasoningDurationMs: 1280,
        toolCalls: [
          {
            id: 'tc-codex-1',
            name: 'security.audit',
            status: 'done',
            summary: '0 critical · 0 high · anti-replay guard verified',
            input: '{"targets":["crypto.ts","companion-server.ts"]}',
            output: 'PASS: strict seq <= previous check + DESKTOP_ONLY_SECRET_VAULT verified.',
            durationMs: 280
          }
        ],
        content: [
          'Security audit **passed** with all E2EE invariants green:',
          '',
          '- Verified HKDF-SHA256 salt binding to `roomId` and `pairingCode`.',
          '- Enforced strict `seq <= previous` anti-replay and sender reflection defense.',
          '- Confirmed `secret_vault_handoff` throws `DESKTOP_ONLY_SECRET_VAULT` server-side and client-side.'
        ].join('\n'),
        diff: CODEX_DIFF_CARD,
        createdAt: now - 210_000
      }
    ],
    [RECENT_SESSION_ID]: [
      {
        id: 'msg-recent-1',
        sessionId: RECENT_SESSION_ID,
        role: 'user',
        content: 'Summarize the CoreBox semantic ranking benchmark results.',
        createdAt: now - 3_600_000 * 3 - 60_000
      },
      {
        id: 'msg-recent-2',
        sessionId: RECENT_SESSION_ID,
        role: 'assistant',
        authorName: 'Tuff Assistant',
        executor: 'Pi',
        content:
          'CoreBox P95 semantic query latency dropped from **38ms** to **11ms** across 40k indexed items with zero frame drops.',
        createdAt: now - 3_600_000 * 3
      }
    ]
  }

  const inbox: RichInboxItem[] = [
    {
      id: DEMO_INBOX_APPROVAL_ID,
      sessionId: CLAUDE_SESSION_ID,
      sessionTitle: 'E2EE Relay Room Buffer & Eviction',
      executor: 'Claude Code',
      branch: 'task/feat/mobile-relay',
      kind: 'permission_approval',
      status: 'pending',
      title: 'Run Relay Verification Suite',
      summary:
        'Claude Code wants to execute the Nexus companion relay unit tests inside the isolated worktree.',
      toolName: 'shell.exec',
      command: 'nice -n 10 pnpm -C apps/nexus-api exec vitest run test/companion-relay.test.ts',
      commandInput:
        'nice -n 10 pnpm -C apps/nexus-api exec vitest run test/companion-relay.test.ts',
      cwd: '/workspace/swarm-relay',
      riskLevel: 'high',
      risk: 'execute',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'deny', label: 'Deny' }
      ],
      createdAt: now - 72_000
    },
    {
      id: DEMO_INBOX_QUESTION_ID,
      sessionId: CLAUDE_SESSION_ID,
      sessionTitle: 'E2EE Relay Room Buffer & Eviction',
      executor: 'Claude Code',
      branch: 'task/feat/mobile-relay',
      kind: 'human_question',
      status: 'pending',
      title: 'Cache eviction strategy?',
      summary:
        'Select the eviction policy for bounded E2EE relay frame buffers when a mobile device stays offline.',
      question: 'Cache eviction strategy?',
      allowCustom: true,
      options: [
        {
          id: 'LRU',
          label: 'LRU',
          description: 'Least Recently Used — predictable O(1) eviction, lowest memory overhead.'
        },
        {
          id: 'LFU',
          label: 'LFU',
          description:
            'Least Frequently Used — preserves hot active sessions during reconnect storms.'
        },
        {
          id: 'ARC',
          label: 'ARC',
          description:
            'Adaptive Replacement Cache — self-tuning balance between recency and frequency.'
        }
      ],
      createdAt: now - 54_000
    },
    {
      id: DEMO_INBOX_SECRET_VAULT_ID,
      sessionId: LEAD_SESSION_ID,
      sessionTitle: 'Tuff Mobile Companion Rollout',
      executor: 'Pi · Lead',
      branch: 'task/feat/tuff-mobile-companion',
      kind: 'secret_vault_handoff',
      status: 'pending',
      title: 'Cloudflare Relay Signing Key Rotation',
      summary:
        'Rotating production relay signing credentials requires direct desktop Keychain authorization.',
      vaultKeyName: 'NEXUS_COMPANION_RELAY_HMAC_KEY',
      desktopOnlyReason:
        'Secret Vault credentials never leave your desktop OS Keychain / DPAPI and cannot be approved or decrypted from mobile.',
      desktopOnly: true,
      createdAt: now - 35_000
    }
  ]

  const quickNotes: Array<{ id: string; title: string; content: string; createdAt: number }> = []

  const syncBadges = (): void => {
    for (const session of sessions) {
      const pending = inbox.filter(
        (item) => item.sessionId === session.id && item.status === 'pending'
      ).length
      session.unreadInboxCount = pending
      session.pendingInboxCount = pending
    }
  }

  const findSession = (id: string): RichSessionSummary => {
    const found = sessions.find((session) => session.id === id)
    if (!found) throw new Error('SESSION_NOT_FOUND')
    return found
  }

  const stopActiveStream = (
    sessionId: string,
    reason: 'cancel' | 'steer',
    steerDirective?: string
  ): boolean => {
    const active = activeStreams.get(sessionId)
    if (!active) return false
    active.cancelled = true
    for (const timer of active.timers) clearTimeout(timer)
    activeStreams.delete(sessionId)

    const list = messagesBySession[sessionId] ?? []
    const msg = list.find((candidate) => candidate.id === active.messageId)
    if (msg) {
      msg.streaming = false
      if (reason === 'steer') {
        msg.steered = true
        msg.steerDirective = steerDirective
      }
      emit(sessionId, 'message_complete', {
        messageId: msg.id,
        role: 'assistant',
        content: msg.content,
        text: msg.content,
        steered: reason === 'steer',
        ...(steerDirective ? { steerDirective } : {}),
        cancelled: reason === 'cancel'
      })
    }
    return true
  }

  const streamAssistantReply = (
    sessionId: string,
    opts: {
      authorName: string
      executor: string
      reasoning: string
      chunks: string[]
      mode?: string
      toolCall?: { name: string; summary: string; input: string; output: string }
      diff?: DemoDiffSummary
      onComplete?: () => void
    }
  ): string => {
    const session = findSession(sessionId)
    const messageId = `msg-${Date.now()}-${randomUUID().slice(0, 6)}`
    const msg: DemoMessage = {
      id: messageId,
      sessionId,
      role: 'assistant',
      authorName: opts.authorName,
      executor: opts.executor,
      content: '',
      reasoning: '',
      streaming: true,
      toolCalls: opts.toolCall
        ? [
            {
              id: `tc-${messageId}`,
              name: opts.toolCall.name,
              status: 'running',
              summary: opts.toolCall.summary,
              input: opts.toolCall.input
            }
          ]
        : undefined,
      createdAt: Date.now()
    }
    if (!messagesBySession[sessionId]) messagesBySession[sessionId] = []
    messagesBySession[sessionId].push(msg)

    session.status = 'working'
    session.updatedAt = Date.now()
    emit(sessionId, 'status_change', {
      status: 'streaming',
      ...(opts.mode ? { mode: opts.mode } : {}),
      summary: session.summary
    })

    const tokenChunks = opts.chunks.flatMap((chunk) => {
      const tokens = chunk.match(/\S+\s*|\n+/g)
      if (!tokens || tokens.length <= 2) return [chunk]
      const grouped: string[] = []
      for (let i = 0; i < tokens.length; i += 2) grouped.push(tokens.slice(i, i + 2).join(''))
      return grouped
    })

    const reasoningParts = opts.reasoning.split(/(?<=\s)/)
    const thinkingSlices = [
      reasoningParts.slice(0, Math.ceil(reasoningParts.length / 2)).join(''),
      reasoningParts.slice(Math.ceil(reasoningParts.length / 2)).join('')
    ].filter(Boolean)

    const steps: Array<() => void> = []

    for (const slice of thinkingSlices) {
      steps.push(() => {
        msg.reasoning = `${msg.reasoning ?? ''}${slice}`
        emit(sessionId, 'thinking_delta', {
          messageId,
          delta: slice,
          authorName: opts.authorName,
          executor: opts.executor
        })
      })
    }

    if (opts.toolCall) {
      const toolId = `tc-${messageId}`
      const tc = opts.toolCall
      steps.push(() => {
        emit(sessionId, 'tool_call', {
          messageId,
          toolCall: {
            id: toolId,
            name: tc.name,
            status: 'running',
            summary: tc.summary,
            input: tc.input
          }
        })
      })
      steps.push(() => {
        const target = msg.toolCalls?.find((entry) => entry.id === toolId)
        if (target) {
          target.status = 'done'
          target.output = tc.output
          target.durationMs = 112
        }
        emit(sessionId, 'tool_result', {
          messageId,
          toolCallId: toolId,
          status: 'done',
          output: tc.output,
          durationMs: 112
        })
      })
    }

    for (const chunk of tokenChunks) {
      steps.push(() => {
        msg.content += chunk
        emit(sessionId, 'message_delta', {
          messageId,
          role: 'assistant',
          delta: chunk,
          text: chunk,
          authorName: opts.authorName,
          executor: opts.executor
        })
      })
    }

    if (opts.diff) {
      const diffPayload = opts.diff
      steps.push(() => {
        msg.diff = diffPayload
        emit(sessionId, 'diff_summary', {
          messageId,
          diff: diffPayload
        })
      })
    }

    steps.push(() => {
      msg.streaming = false
      msg.reasoningDurationMs = Math.max(800, thinkingSlices.length * 420)
      activeStreams.delete(sessionId)
      session.status = 'idle'
      session.updatedAt = Date.now()
      session.lastMessagePreview = msg.content.slice(0, 96)
      emit(sessionId, 'message_complete', {
        messageId,
        role: 'assistant',
        content: msg.content,
        text: msg.content,
        reasoningDurationMs: msg.reasoningDurationMs
      })
      emit(sessionId, 'status_change', {
        status: 'idle',
        summary: session.summary
      })
      opts.onComplete?.()
    })

    if (chunkDelayMs === 0) {
      for (const step of steps) step()
      return messageId
    }

    const handle = {
      cancelled: false,
      timers: [] as ReturnType<typeof setTimeout>[],
      messageId
    }
    activeStreams.set(sessionId, handle)

    let cursorMs = chunkDelayMs
    for (const step of steps) {
      const timer = setTimeout(() => {
        if (handle.cancelled) return
        step()
      }, cursorMs)
      handle.timers.push(timer)
      cursorMs += chunkDelayMs
    }

    return messageId
  }

  return {
    async listSessions() {
      syncBadges()
      return sessions.map((session) => ({ ...session }))
    },

    async readSession(id) {
      const session = findSession(id)
      const messages = (messagesBySession[id] ?? []).map((entry) => structuredClone(entry))
      const content = messages.map((entry) => `[${entry.role}] ${entry.content}`).join('\n')
      return {
        sessionId: id,
        session: { ...session },
        messages,
        content,
        nextCursor: null,
        truncated: false,
        totalChars: content.length
      }
    },

    async sendSession(id, message, mode) {
      const session = findSession(id)
      const text = message.trim()
      if (!text) throw new Error('EMPTY_MESSAGE')

      if (mode === 'steer') {
        stopActiveStream(id, 'steer', text)
      }

      const userMsg: DemoMessage = {
        id: `msg-user-${Date.now()}-${randomUUID().slice(0, 6)}`,
        sessionId: id,
        role: 'user',
        content: text,
        steered: mode === 'steer',
        createdAt: Date.now()
      }
      if (!messagesBySession[id]) messagesBySession[id] = []
      messagesBySession[id].push(userMsg)
      session.updatedAt = Date.now()
      session.lastMessagePreview = text

      const isSteer = mode === 'steer'
      const chunks = isSteer
        ? [
            `Adjusted course immediately for **"${text}"** over live E2EE.\n\n`,
            '- Interrupted the previous turn cleanly with zero stale side-effects.\n',
            '- Kept Desktop Secret Vault strictly air-gapped and verified monotonic frame sequence.\n',
            '- Ready for your next mobile instruction or Human Inbox review.'
          ]
        : [
            `Executed on **${session.title}** (${session.executor}) over live E2EE:\n\n`,
            `1. Received directive: \`${text.slice(0, 72)}\`\n`,
            '2. Verified active worktree status and confirmed zero merge conflicts.\n',
            '3. Streamed incremental status back via AES-256-GCM frames with `afterSeq` cursor tracking.'
          ]

      const replyMessageId = streamAssistantReply(id, {
        authorName: session.role === 'lead' ? 'Lead Tuffer' : session.executor,
        executor: session.executor,
        mode,
        reasoning: isSteer
          ? `Mid-turn steer received over E2EE: "${text}". Re-anchoring plan immediately without discarding confirmed progress.`
          : `Analyzing mobile request "${text}" against ${session.branch ?? 'workspace'} context and active workers.`,
        toolCall: {
          name: isSteer ? 'orchestrator.steer' : 'workspace.inspect',
          summary: isSteer ? 'Re-anchored active turn' : 'Inspected active branch & tests',
          input: JSON.stringify({ sessionId: id, mode, prompt: text.slice(0, 64) }),
          output: isSteer
            ? 'Steer applied smoothly; resumed with updated constraints.'
            : 'Branch healthy · 0 blocking errors.'
        },
        chunks
      })

      return {
        accepted: true,
        mode,
        sessionId: id,
        userMessage: structuredClone(userMsg),
        replyMessageId
      }
    },

    async createSession(input) {
      const executor =
        input.executor ??
        (input.executorProfileId?.includes('claude')
          ? 'Claude Code'
          : input.executorProfileId?.includes('codex')
            ? 'Codex'
            : 'Pi · Lead')
      const executorKind = input.executorProfileId?.includes('claude')
        ? 'claude'
        : input.executorProfileId?.includes('codex')
          ? 'codex'
          : 'pi'
      const role = executor === 'Pi · Lead' ? 'lead' : 'worker'
      const branch = input.branch?.trim() || `task/mobile-${randomUUID().slice(0, 6)}`
      const id = `demo-${randomUUID()}`
      const created: RichSessionSummary = {
        id,
        title: input.title || `New ${executor} Session`,
        role,
        uiRole: role,
        executorProfileId: input.executorProfileId ?? 'default-pi',
        executorKind,
        executor,
        status: 'idle',
        ...(role === 'worker' ? { parentSessionId: input.parentSessionId ?? LEAD_SESSION_ID } : {}),
        worktreeBranch: branch,
        branch,
        updatedAt: Date.now(),
        lastMessagePreview: 'Created from Tuff Mobile Companion',
        summary: 'Created from Tuff Mobile Companion',
        unreadInboxCount: 0,
        pendingInboxCount: 0
      }
      sessions.push(created)
      messagesBySession[id] = [
        {
          id: `msg-init-${id}`,
          sessionId: id,
          role: 'assistant',
          authorName: executor,
          executor,
          content: `Session **${created.title}** initialized on \`${branch}\`. Send a prompt whenever you are ready.`,
          createdAt: Date.now()
        }
      ]
      if (input.initialPrompt) {
        await this.sendSession(id, input.initialPrompt, 'send')
      }
      return { sessionId: created.id, session: { ...created } }
    },

    async cancelSession(id) {
      const session = findSession(id)
      const cancelled = stopActiveStream(id, 'cancel')
      session.status = 'failed'
      session.updatedAt = Date.now()
      emit(id, 'status_change', {
        status: 'idle',
        summary: cancelled ? 'Generation stopped by user' : session.summary
      })
      return { sessionId: id, cancelled, cancelledTaskIds: [], cancelledRunIds: [] }
    },

    async listInbox(filter) {
      return inbox
        .filter(
          (item) =>
            (!filter?.sessionId || item.sessionId === filter.sessionId) &&
            (!filter?.status || item.status === filter.status)
        )
        .map((item) => structuredClone(item))
    },

    async resolveInbox(input) {
      if (input.inboxItemId === DEMO_INBOX_SECRET_VAULT_ID) {
        throw new Error('DESKTOP_ONLY_SECRET_VAULT')
      }
      const item = inbox.find((candidate) => candidate.id === input.inboxItemId)
      if (!item) throw new Error('INBOX_ITEM_NOT_FOUND')
      if (item.kind === 'secret_vault_handoff') {
        throw new Error('DESKTOP_ONLY_SECRET_VAULT')
      }

      const answered =
        input.approved === true ||
        Boolean(input.text) ||
        Boolean(input.selectedOptions && input.selectedOptions.length > 0)
      item.status = answered ? 'answered' : 'withdrawn'
      item.resolvedAt = Date.now()
      item.resolution = {
        decision:
          item.kind === 'permission_approval'
            ? input.approved === true
              ? 'approve'
              : 'deny'
            : 'answer',
        ...(input.selectedOptions ? { selectedOptions: input.selectedOptions } : {}),
        ...(input.text ? { text: input.text } : {}),
        resolvedBy: 'mobile'
      }
      syncBadges()

      emit(item.sessionId, 'inbox_resolved', {
        inboxItemId: item.id,
        status: item.status,
        item: structuredClone(item)
      })

      if (item.id === DEMO_INBOX_QUESTION_ID && item.kind === 'human_question') {
        const chosen = input.selectedOptions?.[0] || input.text || 'LRU'
        const claude = findSession(CLAUDE_SESSION_ID)
        claude.summary = `Resumed with ${chosen} eviction policy`
        streamAssistantReply(CLAUDE_SESSION_ID, {
          authorName: 'Claude Code',
          executor: 'Claude Code',
          reasoning: `User selected "${chosen}" from Mobile Human Inbox over E2EE. Applying ${chosen} eviction policy to relay room ring buffer and confirming zero dropped frames.`,
          toolCall: {
            name: 'relay.apply_policy',
            summary: `Configured ${chosen} eviction on Durable Object buffer`,
            input: JSON.stringify({ policy: chosen, maxFrames: 512 }),
            output: `Applied ${chosen} eviction policy · 14/14 unit tests passing.`
          },
          chunks: [
            `Resumed with **${chosen}** cache eviction policy over live E2EE.\n\n`,
            `- Implemented deterministic \`${chosen}\` eviction inside \`CompanionRelayRoom\` (bounded at 512 encrypted frames).\n`,
            '- Verified `afterSeq` cursor resume across mobile sleep/wake cycles.\n',
            '- Handing summary back to **Lead Tuffer** now.'
          ],
          diff: {
            id: `diff-eviction-${chosen.toLowerCase()}`,
            title: `Implement ${chosen} Relay Buffer Eviction`,
            branch: 'task/feat/mobile-relay',
            additions: 22,
            deletions: 4,
            files: [
              {
                path: 'apps/nexus-api/server/utils/companionRelay.ts',
                additions: 22,
                deletions: 4,
                status: 'modified',
                lines: [
                  {
                    type: 'hunk',
                    content: `@@ -52,6 +52,14 @@ export class RelayRoomBuffer { // policy: ${chosen}`
                  },
                  {
                    type: 'del',
                    oldLine: 53,
                    content: '  evictNext(): void { throw new Error("policy pending") }'
                  },
                  {
                    type: 'add',
                    newLine: 53,
                    content: `  readonly policy = "${chosen}" as const`
                  },
                  {
                    type: 'add',
                    newLine: 54,
                    content: `  evictNext(): void { this.evictBy${chosen}() }`
                  }
                ]
              }
            ]
          },
          onComplete: () => {
            streamAssistantReply(LEAD_SESSION_ID, {
              authorName: 'Lead Tuffer',
              executor: 'Pi · Lead',
              reasoning: `Claude Code finished ${chosen} eviction after mobile Inbox answer. Synthesizing updated readiness status for the user.`,
              chunks: [
                `**Claude Code** resumed and finished the **${chosen}** relay eviction implementation!\n\n`,
                '- Relay buffer cap (512 encrypted frames) and `afterSeq` resume are now green.\n',
                '- Remaining desktop-only item: **Cloudflare Relay Signing Key** stays safely gated in Desktop Secret Vault.'
              ]
            })
          }
        })
      } else if (item.id === DEMO_INBOX_APPROVAL_ID && item.kind === 'permission_approval') {
        const allowed = input.approved === true
        streamAssistantReply(CLAUDE_SESSION_ID, {
          authorName: 'Claude Code',
          executor: 'Claude Code',
          reasoning: allowed
            ? 'Permission granted from mobile Inbox. Executing Nexus relay vitest suite now.'
            : 'Permission denied from mobile Inbox. Skipping shell execution and keeping diff staged.',
          toolCall: allowed
            ? {
                name: 'shell.exec',
                summary: 'vitest run test/companion-relay.test.ts',
                input: item.command ?? '',
                output: '✓ test/companion-relay.test.ts (4 tests) 184ms\nAll tests passed.'
              }
            : undefined,
          chunks: allowed
            ? [
                'Command approved — ran `companion-relay.test.ts`.\n\n',
                '**Result**: `4 passed (4)` in `184ms` with zero E2EE frame leaks.'
              ]
            : [
                'Understood — **denied** shell execution. Leaving the relay patch staged for your desktop review.'
              ]
        })
      }

      return structuredClone(item)
    },

    async quickCapture(content, title) {
      const note = {
        id: randomUUID(),
        title: title ?? 'Mobile capture',
        content,
        createdAt: Date.now()
      }
      quickNotes.unshift(note)
      return note
    },

    dispose() {
      for (const [, handle] of activeStreams) {
        handle.cancelled = true
        for (const timer of handle.timers) clearTimeout(timer)
      }
      activeStreams.clear()
    }
  }
}

export async function createDemoHostServer(
  portOrOptions: number | DemoHostOptions = 0
): Promise<DemoHost> {
  const opts: DemoHostOptions =
    typeof portOrOptions === 'number' ? { port: portOrOptions } : portOrOptions
  const port = opts.port ?? 0
  const hostName = opts.hostName ?? 'MacBook Pro · M4 Max'
  const keyPair = await generateCompanionKeyPair()
  const roomId = `demo-room-${randomUUID()}`
  const pairingCode = '424242'
  const expiresAt = Date.now() + 60 * 60 * 1000
  let server: CompanionServerHandle
  const adapter = createDemoHostAdapter(
    (sessionId, type, payload) => server?.publish(sessionId, type, payload),
    { streamChunkDelayMs: opts.streamChunkDelayMs ?? 0 }
  )
  const rawServer = await startCompanionServer({
    hostId: 'demo-host',
    hostName,
    platform: 'darwin',
    hostKeyPair: keyPair,
    port,
    bindAddress: opts.bindAddress ?? '127.0.0.1',
    advertisedHost: opts.advertisedHost ?? '127.0.0.1',
    adapter,
    pairing: { roomId, pairingCode, expiresAt }
  })
  server = {
    ...rawServer,
    async close() {
      adapter.dispose()
      await rawServer.close()
    }
  }
  const pairing: PairingPayload = {
    v: 1,
    hostId: 'demo-host',
    hostName,
    platform: 'darwin',
    lanUrl: server.url,
    roomId,
    hostPublicKeyB64: keyPair.publicKeyB64,
    pairingCode,
    expiresAt
  }
  const pairingUri = encodePairingUri(pairing)
  const keyFingerprint = formatKeyFingerprint(keyPair.publicKeyB64)
  return { server, pairing, pairingUri, keyFingerprint, adapter }
}

function parsePortArg(argv: string[], defaultPort: number): number {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token) continue
    if (token.startsWith('--port=')) {
      const parsed = Number(token.slice('--port='.length))
      if (Number.isInteger(parsed) && parsed >= 0) return parsed
    } else if (token === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1])
      if (Number.isInteger(parsed) && parsed >= 0) return parsed
    }
  }
  return defaultPort
}

async function runCli(): Promise<void> {
  const port = parsePortArg(process.argv.slice(2), 43129)
  const host = await createDemoHostServer({ port, streamChunkDelayMs: 115 })
  const ready = {
    url: host.server.url,
    healthUrl: host.server.healthUrl,
    pairingUri: host.pairingUri,
    pairingCode: host.pairing.pairingCode,
    roomId: host.pairing.roomId,
    keyFingerprint: host.keyFingerprint
  }
  process.stdout.write(`${JSON.stringify(ready)}\n`)
  const shutdown = (): void => {
    void host.server.close().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

if (import.meta.url === `file://${process.argv[1]}`) void runCli()
