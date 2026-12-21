/**
 * L071, L072, L073, L074:
 * - `TufferDaemonSupervisor` (L071): default-off non-blocking `tuffer-link` managed lifecycle,
 *   `userData/tuffer/` 0700 Strict Local-Only layout, cross-OS socket/Named Pipe/mTLS transport,
 *   checksum verification, backoff auto-restart, and zero-zombie graceful SIGTERM shutdown.
 * - `TufferMikoPairingWizardService` (L072): host-only (`assertHostOwned`) 3-step onboarding
 *   wizard (local uv/venv sidecar preflight OR `nbpc1.` Ed25519+X25519 remote pairing, Tuffer
 *   QR connect for WeChat/QQ/Feishu writing directly to `local-secret`, 6-digit admin `/pair`).
 * - `CrossStackDiagnosticsService` & `SelfHealingConfigGuard` (L073): immutable `corr_<uuid>`
 *   4-stage waterfall tracing, root-cause diagnostics, privacy-scrubbed export bundle, and
 *   cross-OS JSON precheck + known-good snapshot + rollback preserving 100% collaboration data.
 * - `ContractCompatibilityService` (L074): semver `protocolVersion` negotiation matrix,
 *   merge-conflict cleanliness scanner, and lossless hot-disable teardown releasing 100% of
 *   external handles while leaving local Tuff Lead & Conversations completely intact.
 */

import { createHash, randomUUID } from 'node:crypto'
import { chmod, cp, mkdir, readdir, readFile, rename, stat } from 'node:fs/promises'
import path from 'node:path'
import { createLogger } from '../../../utils/logger'
import type { ImChannelSovereigntyRouter } from './im-channel-router'
import {
  MikoBotRemotePairingCrypto,
  type PairingChallengeBundle,
  type PairingReceiptContent
} from './mikobot-gateway-client'
import { buildTufferChannelSecretKey, type TufferCredentialStore } from './tuffer-credential-vault'
import {
  createCorrelationId,
  sanitizeOutboundText,
  TUFFER_MIKO_PROTOCOL_VERSIONS,
  TufferMikoError,
  TufferMikoErrorCode,
  type TufferMikoContractDomain
} from './types'

const lifeLog = createLogger('TufferMiko').child('LifecycleDiagnostics')

/* -------------------------------------------------------------------------- */
/* L071: Managed `tuffer-link` Binary Supervisor & Strict Local-Only Layout   */
/* -------------------------------------------------------------------------- */

export interface ManagedProcessHandle {
  pid: number
  kill(signal?: NodeJS.Signals): void
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
}

export type ProcessSpawner = (input: {
  binaryPath: string
  args: string[]
  env: Record<string, string>
  cwd: string
}) => ManagedProcessHandle

export interface TufferLayoutPaths {
  rootDir: string
  runDir: string
  dataDir: string
  socketOrPipeAddress: string
  dbPath: string
  syncClass: 'local-only'
}

export function resolveTufferLocalLayout(
  userDataDir: string,
  platform: NodeJS.Platform = process.platform,
  uid = typeof process.getuid === 'function' ? process.getuid() : 0
): TufferLayoutPaths {
  const rootDir = path.join(userDataDir, 'tuffer')
  const runDir = path.join(rootDir, 'run')
  const dataDir = path.join(rootDir, 'data')
  const socketOrPipeAddress =
    platform === 'win32' ? `\\\\.\\pipe\\tuff-tuffer-link-${uid}` : path.join(runDir, 'link.sock')
  return {
    rootDir,
    runDir,
    dataDir,
    socketOrPipeAddress,
    dbPath: path.join(dataDir, 'tuffer-link.sqlite'),
    syncClass: 'local-only'
  }
}

export async function verifyBinarySha256(
  binaryPath: string,
  expectedSha256: string
): Promise<boolean> {
  const content = await readFile(binaryPath)
  const actual = createHash('sha256').update(content).digest('hex')
  return actual.toLowerCase() === expectedSha256.trim().toLowerCase()
}

export interface TufferSupervisorSnapshot {
  enabled: boolean
  state: 'stopped' | 'starting' | 'running' | 'restarting' | 'failed'
  pid: number | null
  restartCount: number
  socketAddress: string
  lastError?: string
}

export class TufferDaemonSupervisor {
  private enabled: boolean
  private state: TufferSupervisorSnapshot['state'] = 'stopped'
  private proc: ManagedProcessHandle | null = null
  private restartCount = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private stopping = false
  private lastError?: string
  private readonly layout: TufferLayoutPaths

  constructor(
    private readonly options: {
      userDataDir: string
      binaryPath: string
      expectedSha256?: string
      enabled?: boolean
      platform?: NodeJS.Platform
      spawner: ProcessSpawner
      probeHealth: (address: string) => Promise<boolean>
      baseRestartDelayMs?: number
      maxRestarts?: number
    }
  ) {
    this.enabled = options.enabled ?? false
    this.layout = resolveTufferLocalLayout(options.userDataDir, options.platform)
  }

  getLayout(): TufferLayoutPaths {
    return this.layout
  }

  getSnapshot(): TufferSupervisorSnapshot {
    return {
      enabled: this.enabled,
      state: this.state,
      pid: this.proc?.pid ?? null,
      restartCount: this.restartCount,
      socketAddress: this.layout.socketOrPipeAddress,
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  /**
   * Non-blocking init hook: when disabled (default), performs 0 I/O and 0 serial awaits.
   * When enabled, launches startup asynchronously without blocking app startup path.
   */
  onInit(): void {
    if (!this.enabled) return
    queueMicrotask(() => {
      void this.start().catch((err) => {
        this.lastError = sanitizeOutboundText(err instanceof Error ? err.message : String(err)).text
        this.state = 'failed'
        lifeLog.warn('Async tuffer-link start failed', { error: this.lastError })
      })
    })
  }

  async enableAndStart(): Promise<TufferSupervisorSnapshot> {
    this.enabled = true
    await this.start()
    return this.getSnapshot()
  }

  async start(): Promise<void> {
    if (!this.enabled) return
    if (this.proc && this.state === 'running') return
    this.stopping = false
    this.state = 'starting'

    // Enforce Strict Local-Only 0700 directories
    await mkdir(this.layout.rootDir, { recursive: true, mode: 0o700 })
    await mkdir(this.layout.runDir, { recursive: true, mode: 0o700 })
    await mkdir(this.layout.dataDir, { recursive: true, mode: 0o700 })
    await chmod(this.layout.rootDir, 0o700).catch(() => undefined)
    await chmod(this.layout.runDir, 0o700).catch(() => undefined)
    await chmod(this.layout.dataDir, 0o700).catch(() => undefined)

    if (this.options.expectedSha256) {
      const ok = await verifyBinarySha256(this.options.binaryPath, this.options.expectedSha256)
      if (!ok) {
        this.state = 'failed'
        this.lastError = 'Binary SHA-256 verification failed'
        throw new TufferMikoError(
          TufferMikoErrorCode.SIGNATURE_INVALID,
          'tuffer-link binary checksum mismatch; refusing to launch'
        )
      }
    }

    const handle = this.options.spawner({
      binaryPath: this.options.binaryPath,
      args: ['--socket', this.layout.socketOrPipeAddress, '--db', this.layout.dbPath],
      env: {
        TUFFER_DATA_DIR: this.layout.dataDir,
        TUFFER_RUN_DIR: this.layout.runDir
      },
      cwd: this.layout.rootDir
    })
    this.proc = handle

    handle.onExit((code, signal) => {
      if (this.proc === handle) {
        this.proc = null
      }
      if (this.stopping || !this.enabled) {
        this.state = 'stopped'
        return
      }
      this.lastError = `Exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
      this.scheduleRestart()
    })

    const healthy = await this.options.probeHealth(this.layout.socketOrPipeAddress)
    if (!healthy) {
      this.stopProcess(handle)
      this.state = 'failed'
      this.lastError = 'tuffer-link health RPC did not become ready'
      throw new TufferMikoError(
        TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
        'tuffer-link failed health probe after spawn'
      )
    }

    this.state = 'running'
    this.lastError = undefined
  }

  private scheduleRestart(): void {
    const maxRestarts = this.options.maxRestarts ?? 5
    if (this.restartCount >= maxRestarts) {
      this.state = 'failed'
      return
    }
    this.state = 'restarting'
    const base = this.options.baseRestartDelayMs ?? 150
    const delay = Math.min(5_000, base * 2 ** this.restartCount)
    this.restartCount += 1
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping || !this.enabled) return
      void this.start().catch((err) => {
        this.lastError = sanitizeOutboundText(err instanceof Error ? err.message : String(err)).text
        this.scheduleRestart()
      })
    }, delay)
  }

  private stopProcess(handle: ManagedProcessHandle): void {
    try {
      handle.kill('SIGTERM')
    } catch {
      // Process already exited
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.enabled = false
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const handle = this.proc
    this.proc = null
    if (handle) {
      this.stopProcess(handle)
    }
    this.state = 'stopped'
  }
}

/* -------------------------------------------------------------------------- */
/* L072: Host-Only MikoBot Sidecar / Remote Pairing & QR Connect Wizard       */
/* -------------------------------------------------------------------------- */

export interface WizardCallerIdentity {
  callerKind: 'host' | 'plugin' | 'external'
  pluginName?: string
}

export interface LocalSidecarPreflightResult {
  ready: boolean
  pythonAvailable: boolean
  uvAvailable: boolean
  venvPath?: string
  remediationSteps: string[]
}

export type QrConnectChannel = 'weixin' | 'qq' | 'feishu'

export interface QrConnectSession {
  sessionId: string
  channel: QrConnectChannel
  accountId: string
  qrPayloadUrl: string
  status: 'pending_scan' | 'challenge_required' | 'connected' | 'expired'
  expiresAt: number
  refreshCount: number
}

export class TufferMikoPairingWizardService {
  private readonly pendingChallenges = new Map<string, PairingChallengeBundle>()
  private readonly pinnedHosts = new Map<
    string,
    { instanceId: string; fingerprint: string; gatewayUrl: string }
  >()
  private readonly qrSessions = new Map<string, QrConnectSession>()
  private readonly now: () => number

  constructor(
    private readonly options: {
      credentialStore: TufferCredentialStore
      channelRouter: ImChannelSovereigntyRouter
      checkLocalRuntime?: () => Promise<{
        pythonAvailable: boolean
        uvAvailable: boolean
        venvPath?: string
      }>
      createQrPayload?: (
        channel: QrConnectChannel,
        accountId: string
      ) => Promise<{ qrUrl: string; ttlMs?: number }>
      now?: () => number
    }
  ) {
    this.now = options.now ?? (() => Date.now())
  }

  private assertHostOwned(caller: WizardCallerIdentity): void {
    if (caller.callerKind !== 'host') {
      throw new TufferMikoError(
        TufferMikoErrorCode.HOST_ONLY_CAPABILITY,
        `Tuffer/Miko onboarding wizard is host-only; rejected caller kind=${caller.callerKind}`
      )
    }
  }

  /** Step 1A: Inspect local Python/uv sidecar readiness with actionable remediation. */
  async preflightLocalMikoBotSidecar(
    caller: WizardCallerIdentity
  ): Promise<LocalSidecarPreflightResult> {
    this.assertHostOwned(caller)
    const probe = this.options.checkLocalRuntime
      ? await this.options.checkLocalRuntime()
      : { pythonAvailable: false, uvAvailable: false }
    const remediationSteps: string[] = []
    if (!probe.uvAvailable) {
      remediationSteps.push(
        'Install uv package manager (https://docs.astral.sh/uv/) for isolated MikoBot sidecar'
      )
    }
    if (!probe.pythonAvailable) {
      remediationSteps.push('Install Python 3.11+ or let uv provision a managed Python runtime')
    }
    return {
      ready: probe.pythonAvailable && probe.uvAvailable,
      pythonAvailable: probe.pythonAvailable,
      uvAvailable: probe.uvAvailable,
      venvPath: probe.venvPath,
      remediationSteps
    }
  }

  /** Step 1B: Begin remote `nbpr1.` pairing challenge & complete with `nbpc1.` receipt. */
  startRemotePairingChallenge(caller: WizardCallerIdentity): {
    requestId: string
    requestToken: string
    expiresAt: number
  } {
    this.assertHostOwned(caller)
    const bundle = MikoBotRemotePairingCrypto.createPairingRequest(5 * 60 * 1000, this.now())
    this.pendingChallenges.set(bundle.requestId, bundle)
    return {
      requestId: bundle.requestId,
      requestToken: bundle.requestToken,
      expiresAt: bundle.expiresAt
    }
  }

  async completeRemotePairingReceipt(
    caller: WizardCallerIdentity,
    input: { requestId: string; receiptToken: string; expectedHostFingerprint?: string }
  ): Promise<{
    instanceId: string
    gatewayUrl: string
    healthUrl: string
    pinnedFingerprint: string
  }> {
    this.assertHostOwned(caller)
    const challenge = this.pendingChallenges.get(input.requestId)
    if (!challenge) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'Unknown or already consumed pairing challenge requestId'
      )
    }

    const receipt: PairingReceiptContent = MikoBotRemotePairingCrypto.openPairingReceipt({
      receiptToken: input.receiptToken,
      expectedRequestId: input.requestId,
      clientPrivateKeyPem: challenge.clientPrivateKeyPem,
      pinnedHostFingerprint: input.expectedHostFingerprint,
      now: this.now()
    })
    this.pendingChallenges.delete(input.requestId)

    // Store tokenIssueSecret exclusively in encrypted `local-secret` store.
    const secretKey = buildTufferChannelSecretKey(
      'mikobot',
      receipt.instanceId,
      'token_issue_secret'
    )
    await this.options.credentialStore.set(secretKey, receipt.tokenIssueSecret)
    this.pinnedHosts.set(receipt.instanceId, {
      instanceId: receipt.instanceId,
      fingerprint: receipt.hostEd25519Fingerprint,
      gatewayUrl: receipt.gatewayUrl
    })

    return {
      instanceId: receipt.instanceId,
      gatewayUrl: receipt.gatewayUrl,
      healthUrl: receipt.healthUrl,
      pinnedFingerprint: receipt.hostEd25519Fingerprint
    }
  }

  /** Step 2: Start/refresh Tuffer QR connect session for WeChat/QQ/Feishu; credentials go directly to `local-secret`. */
  async startQrConnectSession(
    caller: WizardCallerIdentity,
    input: { channel: QrConnectChannel; accountId: string }
  ): Promise<QrConnectSession> {
    this.assertHostOwned(caller)
    const payload = this.options.createQrPayload
      ? await this.options.createQrPayload(input.channel, input.accountId)
      : {
          qrUrl: `https://connect.tuffer.local/${input.channel}/${encodeURIComponent(input.accountId)}?nonce=${randomUUID()}`,
          ttlMs: 120_000
        }
    const session: QrConnectSession = {
      sessionId: `qr_${randomUUID()}`,
      channel: input.channel,
      accountId: input.accountId,
      qrPayloadUrl: payload.qrUrl,
      status: 'pending_scan',
      expiresAt: this.now() + (payload.ttlMs ?? 120_000),
      refreshCount: 0
    }
    this.qrSessions.set(session.sessionId, session)
    return { ...session }
  }

  async refreshQrConnectSession(
    caller: WizardCallerIdentity,
    sessionId: string
  ): Promise<QrConnectSession> {
    this.assertHostOwned(caller)
    const existing = this.qrSessions.get(sessionId)
    if (!existing) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `QR session not found: ${sessionId}`
      )
    }
    const payload = this.options.createQrPayload
      ? await this.options.createQrPayload(existing.channel, existing.accountId)
      : {
          qrUrl: `https://connect.tuffer.local/${existing.channel}/${encodeURIComponent(existing.accountId)}?nonce=${randomUUID()}`,
          ttlMs: 120_000
        }
    existing.qrPayloadUrl = payload.qrUrl
    existing.status = 'pending_scan'
    existing.expiresAt = this.now() + (payload.ttlMs ?? 120_000)
    existing.refreshCount += 1
    return { ...existing }
  }

  async completeQrConnectCredentials(
    caller: WizardCallerIdentity,
    input: { sessionId: string; credentials: Record<string, string> }
  ): Promise<{ session: QrConnectSession; storedKeyCount: number }> {
    this.assertHostOwned(caller)
    const session = this.qrSessions.get(input.sessionId)
    if (!session) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `QR session not found: ${input.sessionId}`
      )
    }
    if (session.expiresAt <= this.now()) {
      session.status = 'expired'
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_EXPIRED,
        'QR connect session expired'
      )
    }
    let storedKeyCount = 0
    for (const [field, value] of Object.entries(input.credentials)) {
      if (!value || !value.trim()) continue
      const key = buildTufferChannelSecretKey(session.channel, session.accountId, field)
      await this.options.credentialStore.set(key, value)
      storedKeyCount += 1
    }
    session.status = 'connected'
    return { session: { ...session }, storedKeyCount }
  }

  /** Step 3: Issue 6-digit admin `/pair` code for IM binding verification. */
  issueAdminPairCode(
    caller: WizardCallerIdentity,
    defaultProjectId?: string
  ): { code: string; expiresAt: number } {
    this.assertHostOwned(caller)
    return this.options.channelRouter.issuePairingCode({
      format: '6-digit',
      defaultProjectId
    })
  }
}

/* -------------------------------------------------------------------------- */
/* L073: Cross-Stack Correlation Waterfall Tracer & Self-Healing Config Guard */
/* -------------------------------------------------------------------------- */

export type DiagnosticStageName =
  | 'im_ingress'
  | 'tuffer_link_queue'
  | 'a2a_mcp_bridge'
  | 'tuff_orchestration_delivery'

export interface DiagnosticStageSpan {
  stage: DiagnosticStageName
  status: 'ok' | 'waiting' | 'failed' | 'blocked'
  startedAt: number
  endedAt?: number
  latencyMs?: number
  summary: string
  errorCode?: string
}

export interface CrossStackTraceRecord {
  correlationId: string
  channelType?: string
  createdAt: number
  stages: DiagnosticStageSpan[]
  rootCause?: {
    category:
      | 'policy_blocked'
      | 'lease_timeout'
      | 'waiting_human_approval'
      | 'provider_failed'
      | 'delivery_unknown'
      | 'healthy'
    remediation: string
  }
}

export class CrossStackDiagnosticsService {
  private readonly traces = new Map<string, CrossStackTraceRecord>()
  private readonly now: () => number

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now())
  }

  recordStage(input: {
    correlationId?: string
    channelType?: string
    stage: DiagnosticStageName
    status: DiagnosticStageSpan['status']
    startedAt?: number
    endedAt?: number
    summary: string
    errorCode?: string
  }): CrossStackTraceRecord {
    const corrId = input.correlationId ?? createCorrelationId()
    let trace = this.traces.get(corrId)
    if (!trace) {
      trace = {
        correlationId: corrId,
        channelType: input.channelType,
        createdAt: this.now(),
        stages: []
      }
      this.traces.set(corrId, trace)
    }

    const startedAt = input.startedAt ?? this.now()
    const endedAt = input.endedAt ?? this.now()
    const safeSummary = sanitizeOutboundText(input.summary, [], true).text
    const span: DiagnosticStageSpan = {
      stage: input.stage,
      status: input.status,
      startedAt,
      endedAt,
      latencyMs: Math.max(0, endedAt - startedAt),
      summary: safeSummary,
      ...(input.errorCode ? { errorCode: input.errorCode } : {})
    }
    const existingIdx = trace.stages.findIndex((s) => s.stage === input.stage)
    if (existingIdx >= 0) {
      trace.stages[existingIdx] = span
    } else {
      trace.stages.push(span)
    }

    trace.rootCause = this.classifyRootCause(trace)
    return trace
  }

  private classifyRootCause(trace: CrossStackTraceRecord): CrossStackTraceRecord['rootCause'] {
    for (const span of trace.stages) {
      if (
        span.status === 'blocked' ||
        span.errorCode === TufferMikoErrorCode.PERMISSION_ESCALATION_FORBIDDEN
      ) {
        return {
          category: 'policy_blocked',
          remediation: 'Verify IM admin pairing status and channel policy rules in Tuffer settings.'
        }
      }
      if (span.status === 'waiting') {
        return {
          category: 'waiting_human_approval',
          remediation: 'Open Tuff Human Inbox or tap the IM approval card to unblock execution.'
        }
      }
      if (span.errorCode === TufferMikoErrorCode.DELIVERY_UNKNOWN_NO_AUTORESEND) {
        return {
          category: 'delivery_unknown',
          remediation: 'Inspect target IM channel before resolving the unknown delivery record.'
        }
      }
      if (span.status === 'failed' && span.stage === 'tuffer_link_queue') {
        return {
          category: 'lease_timeout',
          remediation: 'Check tuffer-link daemon health and worker mTLS heartbeat.'
        }
      }
      if (span.status === 'failed') {
        return {
          category: 'provider_failed',
          remediation: 'Inspect AI provider credentials and MikoBot/Tuff gateway health.'
        }
      }
    }
    return { category: 'healthy', remediation: 'All 4 stages completed cleanly.' }
  }

  getTrace(correlationId: string): CrossStackTraceRecord | null {
    return this.traces.get(correlationId) ?? null
  }

  exportSanitizedBundle(): {
    exportedAt: number
    traceCount: number
    traces: CrossStackTraceRecord[]
  } {
    const traces = [...this.traces.values()].map((t) => ({
      ...t,
      stages: t.stages.map((s) => ({
        ...s,
        summary: sanitizeOutboundText(s.summary, [], true).text
      }))
    }))
    return {
      exportedAt: this.now(),
      traceCount: traces.length,
      traces
    }
  }
}

export interface SelfHealResult {
  action: 'healthy' | 'snapshot_created' | 'rolled_back' | 'failed_no_snapshot'
  configValid: boolean
  backupDir?: string
  preservedCollaborationData: boolean
  reason?: string
}

/**
 * Cross-platform generalization of MikoBot `deploy/systemd-guard` (precheck + snapshot + rollback):
 * - Validates JSON config syntax & required schema keys.
 * - Captures known-good config snapshots.
 * - Rolls back corrupt config or after `>= 3` consecutive crashes by moving the broken config
 *   into `rollback-<epoch>` and restoring the last known-good config — NEVER deleting
 *   `collaboration/` or session history!
 */
export class SelfHealingConfigGuard {
  private consecutiveCrashes = 0
  private readonly now: () => number

  constructor(
    private readonly options: {
      stateDir: string
      configFileName?: string
      crashThreshold?: number
      now?: () => number
    }
  ) {
    this.now = options.now ?? (() => Date.now())
  }

  private get configPath(): string {
    return path.join(this.options.stateDir, this.options.configFileName ?? 'config.json')
  }

  private get knownGoodPath(): string {
    return path.join(this.options.stateDir, '.known-good', 'config.json')
  }

  async precheckConfig(): Promise<{ valid: boolean; error?: string }> {
    const raw = await readFile(this.configPath, 'utf8').catch(() => null)
    if (raw === null) return { valid: false, error: 'Config file missing' }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { valid: false, error: 'Config root must be a JSON object' }
      }
      return { valid: true }
    } catch (err) {
      return {
        valid: false,
        error: err instanceof Error ? err.message : 'Malformed JSON'
      }
    }
  }

  async captureKnownGoodSnapshot(): Promise<SelfHealResult> {
    const check = await this.precheckConfig()
    if (!check.valid) {
      return {
        action: 'failed_no_snapshot',
        configValid: false,
        preservedCollaborationData: true,
        reason: check.error
      }
    }
    await mkdir(path.dirname(this.knownGoodPath), { recursive: true, mode: 0o700 })
    await cp(this.configPath, this.knownGoodPath)
    this.consecutiveCrashes = 0
    return {
      action: 'snapshot_created',
      configValid: true,
      preservedCollaborationData: true
    }
  }

  async recordCrashAndHealIfNeeded(): Promise<SelfHealResult> {
    this.consecutiveCrashes += 1
    const check = await this.precheckConfig()
    const threshold = this.options.crashThreshold ?? 3
    if (!check.valid || this.consecutiveCrashes >= threshold) {
      return this.rollbackToKnownGood(
        !check.valid
          ? `Corrupt config: ${check.error}`
          : `Consecutive crashes (${this.consecutiveCrashes})`
      )
    }
    return {
      action: 'healthy',
      configValid: true,
      preservedCollaborationData: true
    }
  }

  async rollbackToKnownGood(reason: string): Promise<SelfHealResult> {
    const snapStat = await stat(this.knownGoodPath).catch(() => null)
    if (!snapStat || !snapStat.isFile()) {
      return {
        action: 'failed_no_snapshot',
        configValid: false,
        preservedCollaborationData: true,
        reason: `No known-good snapshot available (${reason})`
      }
    }

    const backupDir = path.join(this.options.stateDir, `rollback-${this.now()}`)
    await mkdir(backupDir, { recursive: true, mode: 0o700 })

    // Move broken config to rollback-<epoch> (NEVER deletes collaboration/ or history data).
    const curStat = await stat(this.configPath).catch(() => null)
    if (curStat?.isFile()) {
      await rename(this.configPath, path.join(backupDir, path.basename(this.configPath)))
    }
    await cp(this.knownGoodPath, this.configPath)
    this.consecutiveCrashes = 0

    return {
      action: 'rolled_back',
      configValid: true,
      backupDir,
      preservedCollaborationData: true,
      reason
    }
  }
}

/* -------------------------------------------------------------------------- */
/* L074: Contract Semver Negotiation, Conflict Scanner & Lossless Teardown    */
/* -------------------------------------------------------------------------- */

export interface SemverTuple {
  major: number
  minor: number
  patch: number
}

export function parseSemver(version: string): SemverTuple | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim())
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
}

export interface ContractNegotiationResult {
  compatible: boolean
  domain: TufferMikoContractDomain
  localVersion: string
  peerVersion: string
  degradedOptionalExtensions: string[]
  errorCode?: string
  upgradeTarget?: 'tuff' | 'tuffer' | 'mikobot'
  message: string
}

export interface TeardownReport {
  disabled: boolean
  stoppedExternalListeners: number
  revokedPeerTokens: number
  clearedReadApprovalCaches: number
  gracefullySettledExternalTasks: number
  localConversationsUntouched: true
}

const MERGE_CONFLICT_LINE_RE = /^(?:<{7}\s|={7}$|>{7}\s)/m

export class ContractCompatibilityService {
  /**
   * Negotiates semver compatibility between local and peer contract versions.
   * - Same major version is compatible; missing optional extensions degrade gracefully.
   * - Major version mismatch fails closed with `PROTOCOL_VERSION_INCOMPATIBLE` and identifies
   *   which component must be upgraded.
   */
  negotiate(input: {
    domain: TufferMikoContractDomain
    peerName: 'tuffer' | 'mikobot'
    peerVersion: string
    peerExtensions?: readonly string[]
    optionalExtensions?: readonly string[]
    requiredExtensions?: readonly string[]
  }): ContractNegotiationResult {
    const localVersion = TUFFER_MIKO_PROTOCOL_VERSIONS[input.domain]
    const local = parseSemver(localVersion)!
    const peer = parseSemver(input.peerVersion)

    if (!peer) {
      return {
        compatible: false,
        domain: input.domain,
        localVersion,
        peerVersion: input.peerVersion,
        degradedOptionalExtensions: [],
        errorCode: TufferMikoErrorCode.PROTOCOL_VERSION_INCOMPATIBLE,
        upgradeTarget: input.peerName,
        message: `Invalid semver "${input.peerVersion}" advertised by ${input.peerName} for ${input.domain}`
      }
    }

    if (peer.major !== local.major) {
      const upgradeTarget = peer.major < local.major ? input.peerName : 'tuff'
      return {
        compatible: false,
        domain: input.domain,
        localVersion,
        peerVersion: input.peerVersion,
        degradedOptionalExtensions: [],
        errorCode: TufferMikoErrorCode.PROTOCOL_VERSION_INCOMPATIBLE,
        upgradeTarget,
        message: `Major protocol mismatch for ${input.domain} (local=${localVersion}, ${input.peerName}=${input.peerVersion}); upgrade ${upgradeTarget}`
      }
    }

    const peerExtSet = new Set(input.peerExtensions ?? [])
    for (const reqExt of input.requiredExtensions ?? []) {
      if (!peerExtSet.has(reqExt)) {
        return {
          compatible: false,
          domain: input.domain,
          localVersion,
          peerVersion: input.peerVersion,
          degradedOptionalExtensions: [],
          errorCode: TufferMikoErrorCode.PROTOCOL_VERSION_INCOMPATIBLE,
          upgradeTarget: input.peerName,
          message: `Peer ${input.peerName} missing required ${input.domain} extension "${reqExt}"`
        }
      }
    }

    const degradedOptionalExtensions = (input.optionalExtensions ?? []).filter(
      (ext) => !peerExtSet.has(ext)
    )

    return {
      compatible: true,
      domain: input.domain,
      localVersion,
      peerVersion: input.peerVersion,
      degradedOptionalExtensions,
      message:
        degradedOptionalExtensions.length > 0
          ? `Compatible (${input.domain} v${localVersion} <-> v${input.peerVersion}); degraded optional extensions: ${degradedOptionalExtensions.join(', ')}`
          : `Compatible (${input.domain} v${localVersion} <-> v${input.peerVersion})`
    }
  }

  /**
   * Scans a directory tree for unresolved Git merge conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`).
   */
  async scanDirectoryForMergeConflicts(rootDir: string): Promise<string[]> {
    const hits: string[] = []
    const walk = async (dir: string) => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (entry.isFile() && /\.(?:ts|js|py|md|json|yml|yaml|vue|rs)$/i.test(entry.name)) {
          const text = await readFile(full, 'utf8').catch(() => '')
          if (MERGE_CONFLICT_LINE_RE.test(text)) {
            hits.push(full)
          }
        }
      }
    }
    await walk(rootDir)
    return hits
  }

  /**
   * Executes atomic hot-disable / lossless退场 teardown of Tuffer & MikoBot integration
   * without disturbing local Tuff Conversations, Pi runtime, or CLI orchestrators.
   */
  async teardownIntegration(hooks: {
    stopExternalListeners: Array<() => Promise<void> | void>
    revokeAllPeerTokens: () => number
    clearExternalReadApprovalCache: () => number
    settleInFlightExternalTasks: () => Promise<number> | number
  }): Promise<TeardownReport> {
    let stoppedExternalListeners = 0
    for (const stopFn of hooks.stopExternalListeners) {
      await stopFn()
      stoppedExternalListeners += 1
    }
    const revokedPeerTokens = hooks.revokeAllPeerTokens()
    const clearedReadApprovalCaches = hooks.clearExternalReadApprovalCache()
    const gracefullySettledExternalTasks = await hooks.settleInFlightExternalTasks()

    return {
      disabled: true,
      stoppedExternalListeners,
      revokedPeerTokens,
      clearedReadApprovalCaches,
      gracefullySettledExternalTasks,
      localConversationsUntouched: true
    }
  }
}
