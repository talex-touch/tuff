import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { A2AClient, startA2AServer } from '@talex-touch/tuff-intelligence/a2a'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  IdleBudgetSnapshot,
  IdleBudgetState
} from '../../../../service/idle-budget-coordinator'
import {
  buildTufferChannelSecretKey,
  LocalMtlsAuthority,
  LocalSecretTufferCredentialStore,
  migrateLegacyPlaintextCredentialsFile
} from '../tuffer-credential-vault'
import {
  TufferEventDrivenScheduler,
  TufferLinkRpcClient,
  TufferSessionLinkStore,
  TufferTuffBridge,
  type IdleBudgetSource,
  type TufferLinkPushEvent,
  type TufferLinkRpcRequest,
  type TufferLinkRpcResponse,
  type TufferLinkTransport
} from '../tuffer-link-adapter'
import { TufferMikoErrorCode } from '../types'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function createStubTufferTransport() {
  const calls: TufferLinkRpcRequest[] = []
  const listeners = new Set<(ev: TufferLinkPushEvent) => void>()
  const transport: TufferLinkTransport = {
    async send(req): Promise<TufferLinkRpcResponse> {
      calls.push(req)
      return { v: 1, id: req.id, ok: true, result: { accepted: true } }
    },
    async subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
  return {
    transport,
    calls,
    emit(ev: TufferLinkPushEvent) {
      for (const l of listeners) l(ev)
    }
  }
}

function createFakeIdleBudget(initial: IdleBudgetState = 'active'): IdleBudgetSource & {
  setState(next: IdleBudgetState): void
} {
  let state: IdleBudgetState = initial
  const listeners = new Set<(snap: IdleBudgetSnapshot) => void>()
  const snap = (): IdleBudgetSnapshot => ({
    state,
    previousState: null,
    reason: 'init',
    changedAt: Date.now(),
    systemSuspended: state === 'system-suspended',
    screenLocked: false,
    hasVisibleWindow: state === 'active'
  })
  return {
    getSnapshot: snap,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setState(next: IdleBudgetState) {
      state = next
      const s = snap()
      for (const l of listeners) l(s)
    }
  }
}

describe('L051 + L053: DSH-free Tuffer ↔ Tuff A2A handshake, session links, artifacts & reconciliation', () => {
  it('completes real A2A loopback handshake, enforces guest tool rejection & scheduler invariant, and syncs large artifacts + policy cancellation', async () => {
    const dir = await makeTempDir('tuffer-l051-')
    const token = 'tuff-a2a-loopback-bearer-secret-0123456789'
    const cancelledTaskIds: string[] = []

    const server = await startA2AServer({
      port: 0,
      token,
      agentCard: (ctx) => ({
        name: 'Tuff Desktop Lead',
        description: 'Tuff A2A Host',
        url: ctx.url,
        version: '2.4.17',
        protocolVersion: '1.0.0',
        capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true },
        authentication: { schemes: ['Bearer'] },
        skills: [
          { id: 'tuff.chat', name: 'Guest Chat', description: 'Tool-less chat' },
          { id: 'tuff.tuffer.turn', name: 'Lead Turn', description: 'Admin lead orchestration' }
        ]
      }),
      executor: async (ctx) => {
        ctx.signal.addEventListener('abort', () => {
          cancelledTaskIds.push(ctx.task.id)
        })
        ctx.updateStatus('working')
        const inputText = ctx.message.parts
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('')

        if (inputText === 'BIG_OUTPUT') {
          const big = `Header Bearer supersecret_token_99999999999999999\n${'A'.repeat(20 * 1024)}`
          ctx.addArtifact({
            artifactId: 'art-big',
            name: 'big',
            parts: [{ type: 'text', text: big }]
          })
          ctx.updateStatus('completed', undefined, { final: true })
          return
        }

        if (inputText === 'HANG_FOR_POLICY') {
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => resolve(), { once: true })
          })
          ctx.updateStatus('canceled', undefined, { final: true })
          return
        }

        ctx.addArtifact({
          artifactId: 'art-1',
          name: 'reply',
          parts: [{ type: 'text', text: `Echo: ${inputText}` }]
        })
        ctx.updateStatus('completed', undefined, { final: true })
      }
    })

    try {
      const a2aClient = new A2AClient({
        baseUrl: server.origin,
        token,
        allowHttpLoopback: true
      })
      const stub = createStubTufferTransport()
      const rpcClient = new TufferLinkRpcClient(stub.transport)
      const linkPath = path.join(dir, 'tuffer_session_links.json')
      const linkStore = new TufferSessionLinkStore({ persistPath: linkPath })

      const artifacts = new Map<string, string>()
      const canceledRuns: Array<{ sessionId: string; runId: string; reason: string }> = []
      const bridge = new TufferTuffBridge({
        workerId: 'tuff-worker-1',
        rpcClient,
        a2aClient,
        linkStore,
        artifactStore: {
          async putArtifact({ content }) {
            const artifactId = `art_${artifacts.size + 1}`
            artifacts.set(artifactId, content)
            return { artifactId }
          },
          async readArtifact(id) {
            const content = artifacts.get(id)
            return content !== undefined ? { content } : null
          }
        },
        onCancelActiveRun: (sessionId, runId, reason) => {
          canceledRuns.push({ sessionId, runId, reason })
        }
      })

      // 1. Handshake
      const hs = await bridge.handshake()
      expect(hs.agentCard.name).toBe('Tuff Desktop Lead')
      expect(hs.registeredCapabilities).toEqual(['tuff.chat', 'tuff.lead'])
      expect(hs.latencyMs).toBeLessThan(1000)

      // 2. Guest tier MUST reject tool calls 100% fail-closed
      const guestResult = await bridge.processLeasedTask({
        taskId: 'task-guest-tool',
        conversationId: '6:feishu:guest-1',
        capability: 'tuff.chat',
        policyVersion: 1,
        actorTier: 'guest',
        prompt: 'Run shell ls',
        requestedTools: ['tuff_run_shell']
      })
      expect(guestResult.status).toBe('failed')
      expect(guestResult.errorCode).toBe(TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN)

      // 3. Spoofed third-party CLI profileId MUST fail closed (AGENTS.md invariant)
      await expect(
        bridge.processLeasedTask({
          taskId: 'task-spoof-cli',
          conversationId: '6:feishu:admin-1',
          capability: 'tuff.lead',
          policyVersion: 1,
          actorTier: 'admin',
          prompt: 'hi',
          metadata: { profileId: 'profile:cli:codex' }
        })
      ).rejects.toMatchObject({ code: TufferMikoErrorCode.SCHEDULER_INVARIANT_VIOLATION })

      // 4. Large output stored as artifactId with secret redaction + 64 KiB read cap
      const bigRes = await bridge.processLeasedTask({
        taskId: 'task-big',
        conversationId: '6:feishu:admin-1',
        capability: 'tuff.lead',
        policyVersion: 2,
        actorTier: 'admin',
        prompt: 'BIG_OUTPUT'
      })
      expect(bigRes.status).toBe('succeeded')
      expect(bigRes.artifactId).toBe('art_1')
      expect(bigRes.replyText).not.toContain('supersecret_token_99999999999999999')

      // Verify Local-Only file persisted cleanly
      const persistedRaw = JSON.parse(await readFile(linkPath, 'utf8'))
      expect(persistedRaw.syncClass).toBe('local-only')
      expect(persistedRaw.links).toHaveLength(1)

      // Verify 64 KiB bounded read
      artifacts.set('art_huge', 'X'.repeat(80 * 1024))
      const bounded = await bridge.readBoundedArtifact('art_huge', 0)
      expect(bounded.truncated).toBe(true)
      expect(Buffer.byteLength(bounded.content, 'utf8')).toBe(64 * 1024)

      // 5. Policy version change immediately cancels active Tuff run
      const hangPromise = bridge.processLeasedTask({
        taskId: 'task-hang',
        conversationId: '6:feishu:admin-2',
        capability: 'tuff.lead',
        policyVersion: 3,
        actorTier: 'admin',
        prompt: 'HANG_FOR_POLICY'
      })
      await new Promise((r) => setTimeout(r, 40))
      const [hangRes] = await Promise.all([
        hangPromise,
        bridge.getScheduler().handlePushEvent({
          type: 'policy.version_changed',
          conversationId: '6:feishu:admin-2',
          policyVersion: 4,
          timestamp: Date.now()
        })
      ])
      expect(hangRes.status).toBe('cancelled')
      expect(canceledRuns).toHaveLength(1)

      // 6. Reconciliation projection & one-click resolve
      await bridge.handlePushEvent({
        type: 'task.reconciliation_required',
        taskId: 'task-99',
        conversationId: '6:feishu:admin-1',
        timestamp: Date.now()
      })
      expect(linkStore.listPendingReconciliations()).toHaveLength(1)
      const resolved = await bridge.resolveReconciliationItem('rec_task_task-99', 'mark_cancelled')
      expect(resolved.resolution).toBe('mark_cancelled')
      expect(linkStore.listPendingReconciliations()).toHaveLength(0)

      await bridge.dispose()
    } finally {
      await server.close()
    }
  })
})

describe('L052: Tuffer local-secret credential vault & automated mTLS CA rotation/revocation', () => {
  it('migrates and shreds legacy plaintext credentials.json into AES-256-GCM local-secret with zero disk plaintext', async () => {
    const dir = await makeTempDir('tuffer-l052-')
    const store = new LocalSecretTufferCredentialStore(dir)
    const legacyPath = path.join(dir, 'credentials.json')
    const secretToken = 'feishu_bot_super_secret_token_xyz_987654'
    await writeFile(
      legacyPath,
      JSON.stringify({
        'feishu:corp1': { bot_token: secretToken, app_secret: 'app_sec_1234567890' }
      }),
      'utf8'
    )

    const migration = await migrateLegacyPlaintextCredentialsFile(legacyPath, store)
    expect(migration.shreddedLegacyFile).toBe(true)
    expect(migration.migratedKeys).toHaveLength(2)

    // Legacy file must no longer exist
    await expect(stat(legacyPath)).rejects.toThrow()

    // Reading back via encrypted store succeeds
    const key = buildTufferChannelSecretKey('feishu', 'corp1', 'bot_token')
    expect(await store.get(key)).toBe(secretToken)

    // Disk scan of config/secure-store.json must contain ZERO plaintext secret
    const encryptedDisk = await readFile(path.join(dir, 'config', 'secure-store.json'), 'utf8')
    expect(encryptedDisk).not.toContain(secretToken)
    expect(encryptedDisk).not.toContain('app_sec_1234567890')
  })

  it('issues X.509v3 worker certs, supports dual-cert grace rotation, and instantly revokes compromised fingerprints', async () => {
    const dir = await makeTempDir('tuffer-mtls-')
    const store = new LocalSecretTufferCredentialStore(dir)
    let clock = 1_700_000_000_000
    const upserts: Array<{
      workerId: string
      certificateSha256: string
      previousCertificateSha256?: string
    }> = []

    const ca = new LocalMtlsAuthority(store, {
      now: () => clock,
      certValidityMs: 7 * 24 * 60 * 60 * 1000,
      rotationThresholdMs: 48 * 60 * 60 * 1000,
      gracePeriodMs: 10 * 60 * 1000,
      onWorkerUpsert: (payload) => {
        upserts.push(payload)
      }
    })

    const cert1 = await ca.issueWorkerCertificate('remote-mac-1')
    expect(cert1.fingerprintSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(ca.verifyCertificateFingerprint('remote-mac-1', cert1.fingerprintSha256)).toBe(true)
    expect(ca.needsRotation('remote-mac-1')).toBe(false)

    // Advance to 36h before expiry -> rotation triggers with dual-cert grace period
    clock += 6 * 24 * 60 * 60 * 1000
    expect(ca.needsRotation('remote-mac-1')).toBe(true)
    const cert2 = await ca.rotateIfNeeded('remote-mac-1')
    expect(cert2).not.toBeNull()
    expect(cert2!.fingerprintSha256).not.toBe(cert1.fingerprintSha256)
    expect(upserts[1]?.previousCertificateSha256).toBe(cert1.fingerprintSha256)

    // During grace window, BOTH cert1 and cert2 are valid (zero dropped in-flight heartbeats)
    expect(ca.verifyCertificateFingerprint('remote-mac-1', cert1.fingerprintSha256)).toBe(true)
    expect(ca.verifyCertificateFingerprint('remote-mac-1', cert2!.fingerprintSha256)).toBe(true)

    // Instant revocation rejects cert1 immediately (< 1s)
    ca.revokeFingerprint('remote-mac-1', cert1.fingerprintSha256)
    expect(ca.verifyCertificateFingerprint('remote-mac-1', cert1.fingerprintSha256)).toBe(false)
    expect(ca.verifyCertificateFingerprint('remote-mac-1', cert2!.fingerprintSha256)).toBe(true)
  })
})

describe('L054: Event-driven push scheduler & IdleBudgetCoordinator 0 Hz idle soak', () => {
  it('performs 0 maintenance runs and 0 UI refreshes over 10 idle minutes in background-hidden while waking instantly for IM events', async () => {
    vi.useFakeTimers()
    const budget = createFakeIdleBudget('background-hidden')
    const maintained = vi.fn()
    const uiRefreshed = vi.fn()
    const imWoken = vi.fn()

    const scheduler = new TufferEventDrivenScheduler({
      idleBudget: budget,
      onMaintain: maintained,
      onUiRefresh: uiRefreshed,
      onImEvent: imWoken
    })

    // 10-minute idle soak with zero active leases
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(maintained).not.toHaveBeenCalled()
    expect(scheduler.computeNextDeadlineMs()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)

    // IM push event arrives in background-hidden: wakes IM handler immediately, suppresses UI polling at 0 Hz
    await scheduler.handlePushEvent({
      type: 'task.queued',
      taskId: 't-1',
      conversationId: '6:weixin:u1',
      timestamp: Date.now()
    })
    expect(imWoken).toHaveBeenCalledTimes(1)
    expect(uiRefreshed).not.toHaveBeenCalled()

    // Window becomes active -> UI push refreshes resume
    budget.setState('active')
    await scheduler.handlePushEvent({
      type: 'task.queued',
      taskId: 't-2',
      conversationId: '6:weixin:u1',
      timestamp: Date.now()
    })
    expect(uiRefreshed).toHaveBeenCalledTimes(1)

    // Lease deadline schedules single adaptive wakeup instead of 250ms polling
    scheduler.setLeaseDeadline('lease-1', Date.now() + 5_000)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(maintained).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    expect(maintained).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    scheduler.dispose()
  })
})
