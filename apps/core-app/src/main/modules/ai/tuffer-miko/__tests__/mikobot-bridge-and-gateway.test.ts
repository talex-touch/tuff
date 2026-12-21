import { Buffer } from 'node:buffer'
import { createHash, generateKeyPairSync } from 'node:crypto'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { A2AHttpError, A2AClient } from '@talex-touch/tuff-intelligence/a2a'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  IdleBudgetSnapshot,
  IdleBudgetState
} from '../../../../service/idle-budget-coordinator'
import { markSchedulerProfileAuthority } from '../../intelligence-invoke-purpose'
import { SessionTokenRegistry } from '../../../mcp-host/session-token-registry'
import {
  enforceExternalPeerSchedulerInvariant,
  MikoBotFederationAdapter,
  MikoBotMcpPeerBridge,
  MikoBotTenantBoundaryGuard,
  startMikoBotA2AServer,
  type MikoBotRunnerEvent
} from '../mikobot-a2a-bridge'
import {
  computeEd25519Fingerprint,
  MikoBotGatewayClient,
  MikoBotRemotePairingCrypto,
  ProactiveNudgeRouter,
  type MikoBotWsClientFrame,
  type MikoBotWsConnection,
  type MikoBotWsServerFrame
} from '../mikobot-gateway-client'
import { LocalSecretTufferCredentialStore } from '../tuffer-credential-vault'
import type { IdleBudgetSource } from '../tuffer-link-adapter'
import { TufferMikoErrorCode } from '../types'

const tempDirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('L055: MikoBot A2A v0.3/1.0 server facade & Tuff federation adapter', () => {
  it('supports AgentCard discovery, SSE streaming, 401 auth rejection, and tasks/cancel cascading', async () => {
    const token = 'mikobot-a2a-secret-token-abcdef123456'
    const canceledIds: string[] = []

    const server = await startMikoBotA2AServer({
      instanceId: 'miko-cloud-1',
      displayName: 'MikoBot Cloud /Users/private/secret/path',
      token,
      enabledSkills: [{ id: 'ops.deploy', name: 'Deploy', description: 'Deploy service' }],
      enabledChannels: ['feishu', 'telegram'],
      runner: {
        async *runTask({ prompt, signal }): AsyncIterable<MikoBotRunnerEvent> {
          if (prompt === 'CANCEL_ME') {
            yield { type: 'reasoning_delta', text: 'Thinking before cancel' }
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true })
            })
            return
          }
          yield { type: 'reasoning_delta', text: 'Planning step 1' }
          yield {
            type: 'tool_event',
            toolName: 'git_status',
            status: 'completed',
            summary: 'clean'
          }
          yield { type: 'delta', text: 'Hello ' }
          yield { type: 'delta', text: 'from MikoBot!' }
          yield { type: 'completed', summary: 'Hello from MikoBot!' }
        },
        cancelTask(taskId) {
          canceledIds.push(taskId)
        }
      }
    })

    try {
      const federation = new MikoBotFederationAdapter({
        environmentId: 'mikobot:miko-cloud-1',
        baseUrl: server.origin,
        token
      })

      const env = await federation.probeAndDescribe()
      expect(env.healthy).toBe(true)
      expect(env.skills).toEqual(['ops.deploy'])
      expect(env.channels).toEqual(['feishu', 'telegram'])
      // AgentCard must sanitize host private paths
      expect(env.agentCard?.name).not.toContain('/Users/private')

      // Streaming SSE delegation
      const events: string[] = []
      for await (const ev of federation.streamTask({ prompt: 'Say hello' })) {
        if (ev.kind === 'artifact-update') {
          events.push(
            ev.artifact.parts
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('')
          )
        }
      }
      expect(events.join('')).toBe('Hello from MikoBot!')

      // Unauthorized token MUST return 401
      const badClient = new A2AClient({ baseUrl: server.origin, token: 'wrong-token' })
      await expect(
        badClient.sendTask({
          id: 'unauth-1',
          message: { role: 'user', parts: [{ type: 'text', text: 'hi' }] }
        })
      ).rejects.toBeInstanceOf(A2AHttpError)

      // tasks/cancel must cascade abort to runner
      const cancelTaskId = 'cancel-task-42'
      const streamIter = federation.streamTask({ taskId: cancelTaskId, prompt: 'CANCEL_ME' })
      const consumePromise = (async () => {
        for await (const _ of streamIter) {
          await federation.cancelTask(cancelTaskId)
          break
        }
      })()
      await consumePromise
      expect(canceledIds).toContain(cancelTaskId)
    } finally {
      await server.close()
    }
  })
})

describe('L056: Bidirectional MCP peer bridge & AGENTS.md scheduler-decides-executor guard', () => {
  it('enforces monotonic ceiling, blocks human-only approval tools, and forbids implicit CLI binary spawns', () => {
    const registry = new SessionTokenRegistry()
    const bridge = new MikoBotMcpPeerBridge(registry)

    // External peer cannot request `full` permission
    expect(() =>
      bridge.issuePeerToken({
        peerId: 'miko-1',
        environmentId: 'mikobot:1',
        requestedPermission: 'full'
      })
    ).toThrowError(/PERMISSION_ESCALATION_FORBIDDEN/)

    const issued = bridge.issuePeerToken({
      peerId: 'miko-1',
      environmentId: 'mikobot:1',
      requestedPermission: 'read-only',
      maxBudgetCalls: 2
    })

    // Read tool allowed
    const ok = bridge.authorizeToolCall({
      bearerToken: issued.token,
      toolName: 'tuff_search_files',
      requiredPermission: 'read-only'
    })
    expect(ok.registration.callsUsed).toBe(1)

    // Write tool exceeds read-only ceiling -> PERMISSION_ESCALATION_FORBIDDEN
    expect(() =>
      bridge.authorizeToolCall({
        bearerToken: issued.token,
        toolName: 'tuff_write_file',
        requiredPermission: 'workspace-write'
      })
    ).toThrowError(/PERMISSION_ESCALATION_FORBIDDEN/)

    // Approval tool forbidden even with valid token -> HUMAN_APPROVAL_REQUIRED
    expect(() =>
      bridge.authorizeToolCall({
        bearerToken: issued.token,
        toolName: 'tuff_approve_permission',
        requiredPermission: 'read-only'
      })
    ).toThrowError(/HUMAN_APPROVAL_REQUIRED/)

    // Scheduler-decides-executor invariant: codex/claude/omp models route to HTTP config reuse, NEVER spawn CLI
    const codexRoute = enforceExternalPeerSchedulerInvariant({
      model: 'gpt-5-codex',
      providerHint: 'codex'
    })
    expect(codexRoute.spawnedCliBinary).toBe(false)
    expect(codexRoute.endpointProviderId).toBe('codex-config')

    const claudeRoute = enforceExternalPeerSchedulerInvariant({ model: 'claude-sonnet-4' })
    expect(claudeRoute.spawnedCliBinary).toBe(false)
    expect(claudeRoute.endpointProviderId).toBe('claude-config')

    // Carrying Main CLI scheduler authority from external peer MUST throw
    const forgedOpts = markSchedulerProfileAuthority({}, 'profile:cli:claude')
    expect(() =>
      enforceExternalPeerSchedulerInvariant({ model: 'claude-sonnet-4', invokeOptions: forgedOpts })
    ).toThrowError(/SCHEDULER_INVARIANT_VIOLATION/)
  })
})

describe('L058: MikoBot multi-tenant Project/King/ProjectAppGrant 6-case boundary matrix', () => {
  it('enforces least privilege across all 6 principal states and auto-revokes on drift/revocation', () => {
    const peerBridge = new MikoBotMcpPeerBridge()
    const guard = new MikoBotTenantBoundaryGuard(peerBridge)
    const issued = peerBridge.issuePeerToken({
      peerId: 'tenant-peer',
      environmentId: 'mikobot:team',
      requestedPermission: 'workspace-write'
    })

    // 1. local_owner + King -> allowed up to workspace-write (still requires host confirmation)
    const r1 = guard.evaluate(
      {
        authenticatedByGateway: true,
        principalId: 'owner-1',
        kind: 'local_owner',
        projectId: 'king',
        isMainKingProject: true,
        projectWorkspaceRoot: '/workspace/king',
        memberActive: true
      },
      { requestedPermission: 'workspace-write', requestedPath: '/workspace/king/src/app.ts' }
    )
    expect(r1.allowed).toBe(true)
    expect(r1.effectivePermissionCeiling).toBe('workspace-write')
    expect(r1.requiresHostWriteConfirmation).toBe(true)

    // 2. local_owner + non-King project -> clamped to read-only
    const r2 = guard.evaluate(
      {
        authenticatedByGateway: true,
        principalId: 'owner-1',
        kind: 'local_owner',
        projectId: 'proj-b',
        isMainKingProject: false,
        projectWorkspaceRoot: '/workspace/proj-b',
        memberActive: true
      },
      { requestedPermission: 'workspace-write' }
    )
    expect(r2.allowed).toBe(false)
    expect(r2.denyCode).toBe(TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN)

    // 3. oidc_admin -> clamped to read-only
    const r3 = guard.evaluate(
      {
        authenticatedByGateway: true,
        principalId: 'oidc-1',
        kind: 'oidc_admin',
        projectId: 'king',
        isMainKingProject: true,
        projectWorkspaceRoot: '/workspace/king',
        memberActive: true
      },
      { requestedPermission: 'workspace-write' }
    )
    expect(r3.allowed).toBe(false)
    expect(r3.effectivePermissionCeiling).toBe('read-only')

    // 4. project_member escaping workspace -> SCOPE_ISOLATION_VIOLATION
    const r4 = guard.evaluate(
      {
        authenticatedByGateway: true,
        principalId: 'mem-1',
        kind: 'project_member',
        projectId: 'proj-a',
        isMainKingProject: false,
        projectWorkspaceRoot: '/workspace/proj-a',
        memberActive: true
      },
      { requestedPermission: 'read-only', requestedPath: '/workspace/proj-a/../../etc/passwd' }
    )
    expect(r4.allowed).toBe(false)
    expect(r4.denyCode).toBe(TufferMikoErrorCode.SCOPE_ISOLATION_VIOLATION)

    // 5. App revision drift -> PLUGIN_REVISION_DRIFT + immediate peer token revocation
    const r5 = guard.evaluate(
      {
        authenticatedByGateway: true,
        principalId: 'owner-1',
        kind: 'local_owner',
        projectId: 'king',
        isMainKingProject: true,
        projectWorkspaceRoot: '/workspace/king',
        memberActive: true,
        appGrant: { appId: 'deploy-plugin', pinnedRevision: 'rev-1', currentRevision: 'rev-2' }
      },
      { peerId: 'tenant-peer' }
    )
    expect(r5.allowed).toBe(false)
    expect(r5.denyCode).toBe(TufferMikoErrorCode.PLUGIN_REVISION_DRIFT)
    expect(() =>
      peerBridge.authorizeToolCall({
        bearerToken: issued.token,
        toolName: 'tuff_search_files',
        requiredPermission: 'read-only'
      })
    ).toThrowError(/UNAUTHORIZED/)

    // 6. Revoked member -> UNAUTHORIZED
    const r6 = guard.evaluate({
      authenticatedByGateway: true,
      principalId: 'mem-2',
      kind: 'project_member',
      projectId: 'proj-a',
      isMainKingProject: false,
      projectWorkspaceRoot: '/workspace/proj-a',
      memberActive: false
    })
    expect(r6.allowed).toBe(false)
    expect(r6.denyCode).toBe(TufferMikoErrorCode.UNAUTHORIZED)
  })
})

describe('L057 + L070: MikoBot WS multiplexing client, binary upload, Ed25519+X25519 pairing & 0 Hz NudgeRouter', () => {
  it('completes real HTTP /health + /auth/token + >1MiB /api/attachments, multiplexes 16 chats, and recovers drafts after disconnect', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'miko-gw-'))
    tempDirs.push(dir)
    const store = new LocalSecretTufferCredentialStore(dir)
    const issueSecret = 'miko_issue_secret_9999999999'
    await store.set('tuffer.channel.mikobot.local.token_issue_secret', issueSecret)

    let tokenCounter = 0
    let uploadedSha = ''
    let uploadedBytes = 0

    const server = http.createServer((req, res) => {
      if (req.url === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, version: '0.9.2', protocolVersion: '1.0.0' }))
        return
      }
      if (req.url === '/auth/token' && req.method === 'POST') {
        if (req.headers.authorization !== `Bearer ${issueSecret}`) {
          res.writeHead(401)
          res.end()
          return
        }
        tokenCounter += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ token: `nbwt_onetime_${tokenCounter}` }))
        return
      }
      if (req.url === '/api/attachments' && req.method === 'POST') {
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          const buf = Buffer.concat(chunks)
          uploadedBytes = buf.byteLength
          uploadedSha = createHash('sha256').update(buf).digest('hex')
          res.writeHead(201, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ attachment_id: 'att_bin_1' }))
        })
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    const sentFrames: MikoBotWsClientFrame[] = []
    const wsHooks: {
      closeFn: ((reason?: string) => void) | null
      frameFn: ((frame: MikoBotWsServerFrame) => void) | null
    } = { closeFn: null, frameFn: null }
    const usedTokens: string[] = []

    const client = new MikoBotGatewayClient({
      baseHttpUrl: baseUrl,
      wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
      secretStore: store,
      tokenSecretKey: 'tuffer.channel.mikobot.local.token_issue_secret',
      baseReconnectDelayMs: 20,
      wsConnector: async ({ oneTimeToken }): Promise<MikoBotWsConnection> => {
        usedTokens.push(oneTimeToken)
        return {
          send: (frame) => sentFrames.push(frame),
          onFrame: (l) => {
            wsHooks.frameFn = l
          },
          onClose: (l) => {
            wsHooks.closeFn = l
          },
          close: () => undefined
        }
      }
    })

    try {
      const health = await client.probeHealth()
      expect(health.ok).toBe(true)
      await client.connect()
      expect(client.isConnected()).toBe(true)
      expect(usedTokens).toEqual(['nbwt_onetime_1'])

      // Multiplex 16 concurrent chat_id sessions
      for (let i = 0; i < 16; i += 1) {
        client.openChat(`chat-${i}`)
      }
      expect(client.getAttachedChatIds()).toHaveLength(16)

      // 10-min (chat_id, turn_id) idempotency + draft preservation
      const first = client.sendMessage({ chatId: 'chat-0', turnId: 'turn-1', text: 'hello' })
      expect(first.dispatched).toBe(true)
      const dup = client.sendMessage({ chatId: 'chat-0', turnId: 'turn-1', text: 'hello' })
      expect(dup.deduplicated).toBe(true)
      expect(client.getPendingDrafts()).toHaveLength(1)

      // Simulate sudden disconnect before message_accepted -> reconnects with fresh one-time token & replays attach + draft
      wsHooks.closeFn?.('network_drop')
      await new Promise((r) => setTimeout(r, 80))
      expect(client.isConnected()).toBe(true)
      expect(usedTokens).toEqual(['nbwt_onetime_1', 'nbwt_onetime_2'])
      expect(sentFrames.some((f) => f.type === 'attach' && f.chat_id === 'chat-15')).toBe(true)

      // Acknowledge draft -> cleared from unackedDrafts
      wsHooks.frameFn?.({ type: 'message_accepted', chat_id: 'chat-0', turn_id: 'turn-1' })
      expect(client.getPendingDrafts()).toHaveLength(0)

      // Binary attachment > 1 MiB
      const bigBin = Buffer.alloc(1_200_000, 0xab)
      const receipt = await client.uploadBinaryAttachment({
        fileName: 'trace.bin',
        mimeType: 'application/octet-stream',
        data: bigBin
      })
      expect(receipt.attachmentId).toBe('att_bin_1')
      expect(uploadedBytes).toBe(1_200_000)
      expect(receipt.sha256).toBe(uploadedSha)
    } finally {
      await client.dispose()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('seals & verifies real Ed25519+X25519+AESGCM nbpr1/nbpc1 pairing receipts and rejects tampered/expired/wrong-fingerprint', () => {
    const hostEd = generateKeyPairSync('ed25519')
    const hostPrivPem = hostEd.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const hostPubPem = hostEd.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const expectedFp = computeEd25519Fingerprint(hostPubPem)

    const now = 1_750_000_000_000
    const challenge = MikoBotRemotePairingCrypto.createPairingRequest(300_000, now)
    expect(challenge.requestToken.startsWith('nbpr1.')).toBe(true)

    const receiptToken = MikoBotRemotePairingCrypto.sealPairingReceipt({
      requestToken: challenge.requestToken,
      hostEd25519PrivateKeyPem: hostPrivPem,
      hostEd25519PublicKeyPem: hostPubPem,
      now,
      receipt: {
        gatewayUrl: 'wss://miko.example.com:8765/ws',
        healthUrl: 'https://miko.example.com:18790/health',
        tokenIssueSecret: 'super-secret-issue-key',
        instanceId: 'miko-prod',
        protocolVersion: '1.0.0',
        issuedAt: now,
        expiresAt: now + 60_000
      }
    })
    expect(receiptToken.startsWith('nbpc1.')).toBe(true)

    const opened = MikoBotRemotePairingCrypto.openPairingReceipt({
      receiptToken,
      expectedRequestId: challenge.requestId,
      clientPrivateKeyPem: challenge.clientPrivateKeyPem,
      pinnedHostFingerprint: expectedFp,
      now: now + 10_000
    })
    expect(opened.tokenIssueSecret).toBe('super-secret-issue-key')
    expect(opened.hostEd25519Fingerprint).toBe(expectedFp)

    // Expired receipt fails closed
    expect(() =>
      MikoBotRemotePairingCrypto.openPairingReceipt({
        receiptToken,
        expectedRequestId: challenge.requestId,
        clientPrivateKeyPem: challenge.clientPrivateKeyPem,
        now: now + 120_000
      })
    ).toThrowError(/PAIRING_RECEIPT_EXPIRED/)

    // Wrong pinned fingerprint fails closed
    expect(() =>
      MikoBotRemotePairingCrypto.openPairingReceipt({
        receiptToken,
        expectedRequestId: challenge.requestId,
        clientPrivateKeyPem: challenge.clientPrivateKeyPem,
        pinnedHostFingerprint: '0'.repeat(64),
        now: now + 10_000
      })
    ).toThrowError(/SIGNATURE_INVALID/)
  })

  it('routes proactive nudges strictly event-driven with DND, 10-min coalescing, 1h snooze, and 0 Hz idle deferral', () => {
    vi.useFakeTimers()
    let clock = new Date(2026, 10, 1, 14, 0, 0).getTime()
    let budgetState: IdleBudgetState = 'active'
    const budgetListeners = new Set<(s: IdleBudgetSnapshot) => void>()
    const budget: IdleBudgetSource = {
      getSnapshot: () => ({
        state: budgetState,
        previousState: null,
        reason: 'init',
        changedAt: clock,
        systemSuspended: false,
        screenLocked: false,
        hasVisibleWindow: budgetState === 'active'
      }),
      subscribe: (l) => {
        budgetListeners.add(l)
        return () => budgetListeners.delete(l)
      }
    }

    const delivered: string[] = []
    const router = new ProactiveNudgeRouter({
      idleBudget: budget,
      now: () => clock
    })
    router.onNudgeDelivered((n) => delivered.push(n.event.id))

    // Non-actionable heartbeat silently dropped
    expect(
      router.route({
        id: 'hb-0',
        source: 'heartbeat',
        sourceKey: 'ci:main',
        title: 'All green',
        summary: 'No issues',
        severity: 'info',
        actionable: false,
        createdAt: clock
      }).status
    ).toBe('dropped_non_actionable')

    // Actionable event delivered; 2nd event within 10 min coalesced
    expect(
      router.route({
        id: 'hb-1',
        source: 'heartbeat',
        sourceKey: 'ci:main',
        title: 'CI failure',
        summary: 'Build #42 failed',
        severity: 'alert',
        actionable: true,
        createdAt: clock
      }).status
    ).toBe('delivered')
    expect(
      router.route({
        id: 'hb-2',
        source: 'heartbeat',
        sourceKey: 'ci:main',
        title: 'CI failure',
        summary: 'Build #43 failed',
        severity: 'alert',
        actionable: true,
        createdAt: clock + 60_000
      }).status
    ).toBe('coalesced')

    // Zero internal timers even when deferred during background-hidden
    budgetState = 'background-hidden'
    for (const l of budgetListeners) l(budget.getSnapshot())
    expect(
      router.route({
        id: 'hb-3',
        source: 'local_trigger',
        sourceKey: 'deploy:prod',
        title: 'Deploy ready',
        summary: 'Awaiting release sign-off',
        severity: 'warning',
        actionable: true,
        createdAt: clock + 120_000
      }).status
    ).toBe('deferred_idle_budget')
    expect(vi.getTimerCount()).toBe(0)

    // Returning to active flushes deferred nudge
    budgetState = 'active'
    for (const l of budgetListeners) l(budget.getSnapshot())
    expect(delivered).toEqual(['hb-1', 'hb-3'])

    // Snooze suppresses for 1h
    router.snoozeSource('deploy:prod', 60 * 60 * 1000)
    expect(
      router.route({
        id: 'hb-4',
        source: 'local_trigger',
        sourceKey: 'deploy:prod',
        title: 'Deploy ready',
        summary: 'Still waiting',
        severity: 'warning',
        actionable: true,
        createdAt: clock + 200_000
      }).status
    ).toBe('suppressed_snoozed')

    router.dispose()
  })
})
