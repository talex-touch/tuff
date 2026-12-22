import { createServer } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import {
  CompanionReplayGuard,
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  isCompanionEncryptedFrame,
  verifyDeviceChallenge,
  type CompanionEncryptedFrame,
  type CompanionEventEnvelope,
  type CompanionHello,
  type CompanionHelloAck,
  type CompanionKeyPair,
  type CompanionRpcRequest,
  type CompanionRpcResponse,
  type CompanionStreamEvent,
  type PairingPayload
} from '@talex-touch/utils/remote-companion'
import { CompanionAttachmentStore } from './attachment-store'
import type { RemoteCompanionSessionAdapter } from './session-adapter'
import { type CompanionWebSocket, upgradeCompanionWebSocket } from './companion-websocket'

export const COMPANION_MAX_FRAME_BYTES = 256 * 1024
export const COMPANION_EVENT_RING_SIZE = 512
const AUTH_TIMESTAMP_SKEW_MS = 5 * 60 * 1000
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000
const MAX_IDEMPOTENCY_ENTRIES = 512

export type CompanionSocketTransport = 'lan' | 'relay'

export interface CompanionServerPairing {
  roomId: string
  pairingCode: string
  expiresAt: number
}

export interface CompanionTrustedDeviceRecord {
  id: string
  identityPublicKeyB64?: string
  identityFingerprint?: string
  publicKeyFingerprint: string
  revokedAt?: number
}

export interface CompanionPushRegistrationInput {
  deviceId: string
  platform: 'ios' | 'android' | 'web'
  pushToken?: string
  activityPushToken?: string
  webPushEndpoint?: string
  quietHours?: { enabled: boolean; startHour: number; endHour: number; tzOffsetMinutes?: number }
}

export interface CompanionEngineOptions {
  hostId: string
  hostName: string
  platform: PairingPayload['platform']
  hostKeyPair: CompanionKeyPair
  adapter: RemoteCompanionSessionAdapter
  attachmentStore?: CompanionAttachmentStore
  pairing?: CompanionServerPairing | null
  getRelayInfo?: () => { roomId: string; mobileToken: string; expiresAt: number } | null
  lookupTrustedDevice?: (query: {
    deviceId?: string
    identityPublicKeyB64?: string
    fingerprint?: string
  }) => CompanionTrustedDeviceRecord | null
  isDeviceRevoked?: (
    fingerprint: string,
    meta?: { deviceId?: string; identityFingerprint?: string }
  ) => boolean
  onDevicePaired?: (device: {
    deviceId: string
    publicKeyB64: string
    fingerprint: string
    identityPublicKeyB64?: string
    identityFingerprint?: string
    transport: CompanionSocketTransport
    deviceName?: string
    devicePlatform?: string
  }) => void
  onDeviceDisconnected?: (device: { fingerprint: string; deviceId?: string }) => void
  onRegisterPush?: (
    input: CompanionPushRegistrationInput
  ) => Promise<{ ok: boolean }> | { ok: boolean }
  onUnregisterPush?: (deviceId: string) => Promise<{ ok: boolean }> | { ok: boolean }
  onLog?: (message: string, meta?: Record<string, unknown>) => void
}

export interface CompanionServerOptions extends CompanionEngineOptions {
  port: number
  bindAddress?: string
  advertisedHost?: string
}

export interface CompanionSessionEngine {
  setPairing(pairing: CompanionServerPairing | null): void
  setHostKeyPair(nextKeyPair: CompanionKeyPair): void
  attachSocket(socket: CompanionWebSocket, transport?: CompanionSocketTransport): void
  disconnectDevice(fingerprintOrDeviceId: string): number
  getConnectedClientCount(): number
  publish(
    sessionId: string,
    type: CompanionStreamEvent['type'],
    payload: Record<string, unknown>
  ): CompanionStreamEvent
  closeAllClients(): void
}

export interface CompanionServerHandle extends CompanionSessionEngine {
  readonly port: number
  readonly url: string
  readonly healthUrl: string
  close(): Promise<void>
}

interface ConnectedMobile {
  socket: CompanionWebSocket
  transport: CompanionSocketTransport
  sessionKey: CryptoKey
  deviceId: string
  fingerprint: string
  identityFingerprint?: string
  sendSeq: number
  subscribed: boolean
  replayGuard: CompanionReplayGuard
  sendChain: Promise<void>
  recvChain: Promise<void>
}

function parseJson(data: Uint8Array): unknown {
  if (data.byteLength > COMPANION_MAX_FRAME_BYTES) throw new Error('COMPANION_FRAME_TOO_LARGE')
  return JSON.parse(new TextDecoder().decode(data)) as unknown
}

function isHello(value: unknown): value is CompanionHello {
  return Boolean(
    value &&
    typeof value === 'object' &&
    (value as Record<string, unknown>).kind === 'hello' &&
    (value as Record<string, unknown>).v === 1 &&
    (value as Record<string, unknown>).sender === 'mobile' &&
    typeof (value as Record<string, unknown>).roomId === 'string' &&
    typeof (value as Record<string, unknown>).pairingCode === 'string' &&
    typeof (value as Record<string, unknown>).curve === 'string' &&
    typeof (value as Record<string, unknown>).publicKeyB64 === 'string'
  )
}

function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function rpcError(id: string, code: string, message: string): CompanionRpcResponse {
  return { kind: 'rpc_response', id, ok: false, error: { code, message } }
}

function getString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  return typeof value === 'string' ? value.trim() : ''
}

function sanitizeHelloMeta(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  let stripped = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0x20 && code !== 0x7f) stripped += value[i]
  }
  const cleaned = stripped.trim()
  if (!cleaned) return undefined
  return cleaned.slice(0, maxLength)
}

export class BoundedCompanionEventRing {
  private readonly items: CompanionStreamEvent[] = []

  constructor(private readonly maxSize = COMPANION_EVENT_RING_SIZE) {}

  push(event: CompanionStreamEvent): void {
    this.items.push(event)
    while (this.items.length > this.maxSize) this.items.shift()
  }

  after(seq: number): CompanionStreamEvent[] {
    return this.items.filter((event) => event.seq > seq)
  }

  get firstSeq(): number | null {
    return this.items[0]?.seq ?? null
  }

  get lastSeq(): number {
    return this.items.at(-1)?.seq ?? 0
  }
}

/**
 * Transport-agnostic E2EE companion session engine shared by both direct LAN WebSockets
 * and the outbound Nexus blind relay WebSocket client.
 *
 * Supports:
 * - Two-phase E2EE trust: one-time QR pairing bootstrap + persistent ECDSA-P256 device identity
 *   reconnection with fresh ephemeral ECDH per socket (L075).
 * - Transactional 10-min `clientRequestId` idempotency deduplication (L077).
 * - Full Companion RPC surface for DAG, Queue, Capabilities, Worktree Diff/Merge, Attachments,
 *   OIU bidirectional actions, Remote Preview inspection, Zero-Knowledge Push, and Voice ASR.
 */
export function createCompanionSessionEngine(
  options: CompanionEngineOptions
): CompanionSessionEngine {
  let pairing = options.pairing ?? null
  let activeHostKeyPair = options.hostKeyPair
  let eventSeq = 0
  const eventRing = new BoundedCompanionEventRing()
  const clients = new Set<ConnectedMobile>()
  const usedAuthNonces = new Map<string, number>()
  const idempotencyCache = new Map<string, { result: unknown; expiresAt: number }>()
  const attachmentStore = options.attachmentStore ?? new CompanionAttachmentStore()

  const rememberNonce = (nonce: string): boolean => {
    const now = Date.now()
    for (const [k, exp] of usedAuthNonces) {
      if (exp <= now) usedAuthNonces.delete(k)
    }
    if (usedAuthNonces.has(nonce)) return false
    usedAuthNonces.set(nonce, now + AUTH_TIMESTAMP_SKEW_MS * 2)
    return true
  }

  const getCachedIdempotent = (key: string): { hit: boolean; result?: unknown } => {
    if (!key) return { hit: false }
    const now = Date.now()
    const cached = idempotencyCache.get(key)
    if (cached && cached.expiresAt > now) return { hit: true, result: cached.result }
    if (cached) idempotencyCache.delete(key)
    return { hit: false }
  }

  const setCachedIdempotent = (key: string, result: unknown): void => {
    if (!key) return
    const now = Date.now()
    idempotencyCache.set(key, { result, expiresAt: now + IDEMPOTENCY_TTL_MS })
    while (idempotencyCache.size > MAX_IDEMPOTENCY_ENTRIES) {
      const oldest = idempotencyCache.keys().next().value
      if (!oldest) break
      idempotencyCache.delete(oldest)
    }
  }

  const sendEncrypted = (
    client: ConnectedMobile,
    payload: Record<string, unknown>
  ): Promise<void> => {
    const task = client.sendChain.then(async () => {
      if (client.socket.readyState !== 1) return
      client.sendSeq += 1
      const frame = await encryptCompanionFrame(client.sessionKey, payload, client.sendSeq, 'host')
      if (client.socket.readyState !== 1) return
      client.socket.sendText(JSON.stringify(frame))
    })
    client.sendChain = task.catch(() => {})
    return task
  }

  const sendResponse = async (
    client: ConnectedMobile,
    response: CompanionRpcResponse
  ): Promise<void> => {
    await sendEncrypted(client, response as unknown as Record<string, unknown>)
  }

  const broadcast = (event: CompanionStreamEvent): void => {
    const envelope: CompanionEventEnvelope = { kind: 'stream_event', event }
    for (const client of clients) {
      if (!client.subscribed) continue
      void sendEncrypted(client, envelope as unknown as Record<string, unknown>)
    }
  }

  const resolveRpc = async (
    client: ConnectedMobile,
    request: CompanionRpcRequest
  ): Promise<void> => {
    const params = request.params && typeof request.params === 'object' ? request.params : {}
    try {
      let result: unknown
      switch (request.method) {
        case 'host.info': {
          const theme = options.adapter.syncTheme ? await options.adapter.syncTheme() : undefined
          result = {
            hostId: options.hostId,
            hostName: options.hostName,
            platform: options.platform,
            protocolVersion: 1,
            publicKeyFingerprint: formatKeyFingerprint(activeHostKeyPair.publicKeyB64),
            deviceId: client.deviceId,
            ...(theme ? { theme } : {})
          }
          break
        }
        case 'host.capabilities':
          result = options.adapter.getCapabilities
            ? await options.adapter.getCapabilities()
            : { executors: [], protocolVersion: 1 }
          break
        case 'host.themeSync':
          result = options.adapter.syncTheme
            ? await options.adapter.syncTheme(
                params.mode === 'system' || params.mode === 'light' || params.mode === 'dark'
                  ? {
                      mode: params.mode,
                      highContrast: params.highContrast === true
                    }
                  : undefined
              )
            : { mode: 'dark', highContrast: false, updatedAt: Date.now() }
          break
        case 'projects.list':
          result = options.adapter.listProjects
            ? await options.adapter.listProjects()
            : { projects: [] }
          break
        case 'sessions.list':
          result = await options.adapter.listSessions()
          break
        case 'sessions.search':
          result = options.adapter.searchSessions
            ? await options.adapter.searchSessions(
                getString(params, 'query'),
                getString(params, 'projectId') || undefined
              )
            : { sessions: await options.adapter.listSessions() }
          break
        case 'sessions.dag':
          result = options.adapter.getSessionDag
            ? await options.adapter.getSessionDag(getString(params, 'rootSessionId') || undefined)
            : { nodes: [] }
          break
        case 'sessions.read':
          result = await options.adapter.readSession(
            getString(params, 'sessionId'),
            params.view === 'activity' ? 'activity' : 'messages',
            getString(params, 'cursor') || undefined,
            {
              format: params.format === 'raw' ? 'raw' : 'structured',
              ...(typeof params.limit === 'number' ? { limit: params.limit } : {})
            }
          )
          break
        case 'sessions.subscribe': {
          const afterSeq = Number(params.afterSeq ?? 0)
          if (!Number.isSafeInteger(afterSeq) || afterSeq < 0)
            throw new Error('COMPANION_INVALID_CURSOR')
          if (eventRing.firstSeq !== null && afterSeq < eventRing.firstSeq - 1)
            throw new Error('COMPANION_CURSOR_EXPIRED')
          client.subscribed = true
          for (const event of eventRing.after(afterSeq)) {
            await sendEncrypted(client, { kind: 'stream_event', event })
          }
          result = { subscribed: true, afterSeq, latestSeq: eventRing.lastSeq }
          break
        }
        case 'sessions.send': {
          const clientRequestId = getString(params, 'clientRequestId')
          const idemKey = clientRequestId ? `send:${client.deviceId}:${clientRequestId}` : ''
          const cached = getCachedIdempotent(idemKey)
          if (cached.hit) {
            result = {
              ...(typeof cached.result === 'object' && cached.result ? cached.result : {}),
              deduplicated: true
            }
            break
          }
          const attachmentIds = Array.isArray(params.attachmentIds)
            ? params.attachmentIds.filter(
                (id): id is string => typeof id === 'string' && id.trim().length > 0
              )
            : undefined
          const attachments = attachmentIds ? attachmentStore.resolveMany(attachmentIds) : undefined
          const mode =
            params.mode === 'steer'
              ? 'steer'
              : params.mode === 'queue'
                ? 'queue'
                : params.mode === 'restart'
                  ? 'restart'
                  : 'send'
          result = await options.adapter.sendSession(
            getString(params, 'sessionId'),
            getString(params, 'message') || getString(params, 'content'),
            mode,
            {
              ...(attachmentIds ? { attachmentIds } : {}),
              ...(attachments ? { attachments } : {}),
              ...(clientRequestId ? { clientRequestId } : {})
            }
          )
          setCachedIdempotent(idemKey, result)
          break
        }
        case 'sessions.create':
          result = await options.adapter.createSession({
            title: getString(params, 'title') || 'Mobile session',
            ...(getString(params, 'initialPrompt') || getString(params, 'prompt')
              ? { initialPrompt: getString(params, 'initialPrompt') || getString(params, 'prompt') }
              : {}),
            executorProfileId: getString(params, 'executorProfileId') || 'default-pi',
            ...(getString(params, 'model') ? { model: getString(params, 'model') } : {}),
            ...(getString(params, 'reasoningEffort')
              ? { reasoningEffort: getString(params, 'reasoningEffort') }
              : {}),
            ...(getString(params, 'parentSessionId')
              ? { parentSessionId: getString(params, 'parentSessionId') }
              : {}),
            ...(getString(params, 'projectId')
              ? { projectId: getString(params, 'projectId') }
              : {}),
            ...(params.workspaceStrategy === 'new_worktree' || params.workspaceStrategy === 'reuse'
              ? { workspaceStrategy: params.workspaceStrategy }
              : {}),
            ...(getString(params, 'branch') ? { branch: getString(params, 'branch') } : {}),
            ...(getString(params, 'baseRef') ? { baseRef: getString(params, 'baseRef') } : {}),
            ...(getString(params, 'executor') ? { executor: getString(params, 'executor') } : {})
          })
          break
        case 'sessions.configure':
          if (!options.adapter.configureSession) throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.configureSession({
            sessionId: getString(params, 'sessionId'),
            ...(getString(params, 'executorProfileId')
              ? { executorProfileId: getString(params, 'executorProfileId') }
              : {}),
            ...(getString(params, 'model') ? { model: getString(params, 'model') } : {}),
            ...(getString(params, 'reasoningEffort')
              ? { reasoningEffort: getString(params, 'reasoningEffort') }
              : {})
          })
          break
        case 'sessions.queue':
          if (!options.adapter.manageQueue) throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.manageQueue({
            sessionId: getString(params, 'sessionId'),
            action: (getString(params, 'action') || 'list') as
              | 'list'
              | 'edit'
              | 'cancel'
              | 'reorder'
              | 'promote_to_steer',
            ...(getString(params, 'queuedRunId')
              ? { queuedRunId: getString(params, 'queuedRunId') }
              : {}),
            ...(params.beforeRunId === null
              ? { beforeRunId: null }
              : getString(params, 'beforeRunId')
                ? { beforeRunId: getString(params, 'beforeRunId') }
                : {}),
            ...(getString(params, 'text') ? { text: getString(params, 'text') } : {})
          })
          break
        case 'sessions.cancel':
          result = await options.adapter.cancelSession(
            getString(params, 'sessionId'),
            getString(params, 'reason') || undefined
          )
          break
        case 'sessions.cancelTree':
          if (options.adapter.cancelSessionTree) {
            result = await options.adapter.cancelSessionTree(
              getString(params, 'sessionId'),
              getString(params, 'reason') || undefined
            )
          } else {
            await options.adapter.cancelSession(
              getString(params, 'sessionId'),
              getString(params, 'reason') || undefined
            )
            result = {
              rootSessionId: getString(params, 'sessionId'),
              cancelledSessionIds: [getString(params, 'sessionId')],
              cancelledTaskIds: []
            }
          }
          break
        case 'worktree.status':
          result = options.adapter.getWorktreeStatus
            ? await options.adapter.getWorktreeStatus(getString(params, 'sessionId'))
            : {
                sessionId: getString(params, 'sessionId'),
                attached: false,
                dirty: false,
                changedFilesCount: 0,
                files: []
              }
          break
        case 'worktree.diffFile':
          result = options.adapter.getWorktreeDiffFile
            ? await options.adapter.getWorktreeDiffFile({
                sessionId: getString(params, 'sessionId'),
                ...(getString(params, 'filePath')
                  ? { filePath: getString(params, 'filePath') }
                  : {}),
                ...(typeof params.offset === 'number' ? { offset: params.offset } : {}),
                ...(typeof params.maxBytes === 'number' ? { maxBytes: params.maxBytes } : {})
              })
            : {
                sessionId: getString(params, 'sessionId'),
                files: [],
                totalAdditions: 0,
                totalDeletions: 0,
                truncated: false
              }
          break
        case 'worktree.mergeBack':
          if (!options.adapter.mergeWorktreeBack) throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.mergeWorktreeBack({
            sessionId: getString(params, 'sessionId'),
            action: params.action === 'discard' ? 'discard' : 'merge_back',
            ...(getString(params, 'targetBranch')
              ? { targetBranch: getString(params, 'targetBranch') }
              : {}),
            ...(typeof params.biometricVerifiedAt === 'number'
              ? { biometricVerifiedAt: params.biometricVerifiedAt }
              : {})
          })
          break
        case 'attachments.prepare':
          result = attachmentStore.prepare({
            name: getString(params, 'name') || 'upload.bin',
            mimeType: getString(params, 'mimeType') || 'application/octet-stream',
            sizeBytes: Number(params.sizeBytes ?? 0),
            ...(getString(params, 'sha256') ? { sha256: getString(params, 'sha256') } : {})
          })
          break
        case 'attachments.chunk':
          result = attachmentStore.appendChunk({
            uploadId: getString(params, 'uploadId'),
            index: Number(params.index ?? -1),
            dataB64: getString(params, 'dataB64')
          })
          break
        case 'attachments.commit':
          result = await attachmentStore.commit({
            uploadId: getString(params, 'uploadId'),
            ...(getString(params, 'sha256') ? { sha256: getString(params, 'sha256') } : {})
          })
          break
        case 'ui.dispatchAction':
          if (!options.adapter.dispatchUiAction) throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.dispatchUiAction({
            sessionId: getString(params, 'sessionId'),
            cardId: getString(params, 'cardId'),
            action: getString(params, 'action'),
            ...(params.payload && typeof params.payload === 'object'
              ? { payload: params.payload as Record<string, unknown> }
              : {}),
            sideEffect: params.sideEffect === true
          })
          break
        case 'ui.syncState':
          if (!options.adapter.syncUiState) throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.syncUiState({
            sessionId: getString(params, 'sessionId'),
            cardId: getString(params, 'cardId'),
            state:
              params.state && typeof params.state === 'object'
                ? (params.state as Record<string, unknown>)
                : {}
          })
          break
        case 'preview.list':
          result = options.adapter.listPreviews
            ? await options.adapter.listPreviews(getString(params, 'sessionId') || undefined)
            : { previews: [] }
          break
        case 'preview.snapshot':
          if (!options.adapter.capturePreviewSnapshot)
            throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.capturePreviewSnapshot({
            sessionId: getString(params, 'sessionId'),
            ...(getString(params, 'previewId')
              ? { previewId: getString(params, 'previewId') }
              : {}),
            ...(typeof params.maxWidth === 'number' ? { maxWidth: params.maxWidth } : {})
          })
          break
        case 'preview.annotateSteer':
          if (!options.adapter.annotatePreviewSteer)
            throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.annotatePreviewSteer({
            sessionId: getString(params, 'sessionId'),
            previewId: getString(params, 'previewId'),
            xRatio: Number(params.xRatio ?? 0.5),
            yRatio: Number(params.yRatio ?? 0.5),
            note: getString(params, 'note')
          })
          break
        case 'push.register':
          if (options.onRegisterPush) {
            result = await options.onRegisterPush({
              deviceId: client.deviceId,
              platform:
                params.platform === 'ios' ||
                params.platform === 'android' ||
                params.platform === 'web'
                  ? params.platform
                  : 'ios',
              ...(getString(params, 'pushToken')
                ? { pushToken: getString(params, 'pushToken') }
                : {}),
              ...(getString(params, 'activityPushToken')
                ? { activityPushToken: getString(params, 'activityPushToken') }
                : {}),
              ...(getString(params, 'webPushEndpoint')
                ? { webPushEndpoint: getString(params, 'webPushEndpoint') }
                : {}),
              ...(params.quietHours && typeof params.quietHours === 'object'
                ? {
                    quietHours: params.quietHours as CompanionPushRegistrationInput['quietHours']
                  }
                : {})
            })
          } else {
            result = { ok: true }
          }
          break
        case 'push.unregister':
          result = options.onUnregisterPush
            ? await options.onUnregisterPush(client.deviceId)
            : { ok: true }
          break
        case 'voice.transcribeChunk':
          if (!options.adapter.transcribeVoiceChunk)
            throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.transcribeVoiceChunk({
            streamId: getString(params, 'streamId') || `voice_${client.deviceId}`,
            ...(getString(params, 'locale') ? { locale: getString(params, 'locale') } : {}),
            ...(getString(params, 'pcmBase64')
              ? { pcmBase64: getString(params, 'pcmBase64') }
              : {}),
            ...(getString(params, 'interimText')
              ? { interimText: getString(params, 'interimText') }
              : {})
          })
          break
        case 'voice.finish':
          if (!options.adapter.finishVoiceTranscription)
            throw new Error('COMPANION_METHOD_NOT_SUPPORTED')
          result = await options.adapter.finishVoiceTranscription({
            streamId: getString(params, 'streamId') || `voice_${client.deviceId}`,
            ...(getString(params, 'locale') ? { locale: getString(params, 'locale') } : {})
          })
          break
        case 'inbox.list':
          result = await options.adapter.listInbox({
            ...(getString(params, 'sessionId')
              ? { sessionId: getString(params, 'sessionId') }
              : {}),
            ...(params.status === 'pending' ||
            params.status === 'answered' ||
            params.status === 'withdrawn' ||
            params.status === 'expired'
              ? { status: params.status }
              : {})
          })
          break
        case 'inbox.resolve': {
          if (params.kind === 'secret_vault_handoff') throw new Error('DESKTOP_ONLY_SECRET_VAULT')
          result = await options.adapter.resolveInbox({
            inboxItemId: getString(params, 'inboxItemId') || getString(params, 'itemId'),
            approved: params.approved === true,
            ...(typeof params.remember === 'boolean' ? { remember: params.remember } : {}),
            ...(getString(params, 'text') ? { text: getString(params, 'text') } : {}),
            ...(Array.isArray(params.selectedOptions)
              ? {
                  selectedOptions: params.selectedOptions.filter(
                    (item): item is string => typeof item === 'string'
                  )
                }
              : {}),
            ...(typeof params.additionalAutoTurns === 'number' &&
            Number.isSafeInteger(params.additionalAutoTurns)
              ? { additionalAutoTurns: params.additionalAutoTurns }
              : {}),
            ...(typeof params.biometricVerifiedAt === 'number'
              ? { biometricVerifiedAt: params.biometricVerifiedAt }
              : {})
          })
          break
        }
        case 'notes.quickCapture': {
          const clientRequestId = getString(params, 'clientRequestId')
          const idemKey = clientRequestId ? `note:${client.deviceId}:${clientRequestId}` : ''
          const cached = getCachedIdempotent(idemKey)
          if (cached.hit) {
            result = {
              ...(typeof cached.result === 'object' && cached.result ? cached.result : {}),
              deduplicated: true
            }
            break
          }
          const tags = Array.isArray(params.tags)
            ? params.tags.filter((item): item is string => typeof item === 'string')
            : undefined
          const attachmentIds = Array.isArray(params.attachmentIds)
            ? params.attachmentIds.filter((item): item is string => typeof item === 'string')
            : undefined
          result = await options.adapter.quickCapture(
            getString(params, 'content') || getString(params, 'text'),
            getString(params, 'title') || undefined,
            {
              ...(tags ? { tags } : {}),
              ...(getString(params, 'sessionId')
                ? { sessionId: getString(params, 'sessionId') }
                : {}),
              ...(attachmentIds ? { attachmentIds } : {})
            }
          )
          setCachedIdempotent(idemKey, result)
          break
        }
        default:
          throw new Error('COMPANION_METHOD_NOT_FOUND')
      }
      await sendResponse(client, { kind: 'rpc_response', id: request.id, ok: true, result })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await sendResponse(client, rpcError(request.id, message, message))
    }
  }

  const attachSocket = (
    socket: CompanionWebSocket,
    transport: CompanionSocketTransport = 'lan'
  ): void => {
    let client: ConnectedMobile | null = null
    const reject = (code: number, reason: string): void => {
      if (client) {
        clients.delete(client)
        options.onDeviceDisconnected?.({
          fingerprint: client.fingerprint,
          deviceId: client.deviceId
        })
        client = null
      }
      try {
        socket.close(code, reason)
      } catch {
        /* already closed */
      }
    }

    const startHandshake = async (hello: CompanionHello): Promise<void> => {
      if (hello.curve !== activeHostKeyPair.curve) {
        reject(1008, 'pairing rejected')
        return
      }

      let fingerprint: string
      try {
        fingerprint = formatKeyFingerprint(hello.publicKeyB64)
      } catch {
        reject(1008, 'invalid public key')
        return
      }

      const identityPubB64 =
        typeof hello.identityPublicKeyB64 === 'string' && hello.identityPublicKeyB64.trim()
          ? hello.identityPublicKeyB64.trim()
          : undefined
      let identityFingerprint: string | undefined
      if (identityPubB64) {
        try {
          identityFingerprint = formatKeyFingerprint(identityPubB64)
        } catch {
          reject(1008, 'invalid identity key')
          return
        }
      }

      const authMode = hello.authMode === 'device_identity' ? 'device_identity' : 'pairing'
      let resolvedDeviceId =
        typeof hello.deviceId === 'string' && hello.deviceId.trim() ? hello.deviceId.trim() : ''
      let hkdfContext = ''

      if (authMode === 'device_identity') {
        // Persistent device identity reconnect (works after 5-min pairing TTL & CoreApp restart!)
        if (
          !resolvedDeviceId ||
          !identityPubB64 ||
          !hello.authNonce ||
          typeof hello.authTimestamp !== 'number' ||
          !hello.authSignatureB64
        ) {
          reject(1008, 'device identity auth incomplete')
          return
        }
        if (Math.abs(Date.now() - hello.authTimestamp) > AUTH_TIMESTAMP_SKEW_MS) {
          reject(1008, 'auth timestamp expired')
          return
        }
        if (!rememberNonce(hello.authNonce)) {
          reject(1008, 'auth nonce replayed')
          return
        }
        const trusted = options.lookupTrustedDevice?.({
          deviceId: resolvedDeviceId,
          identityPublicKeyB64: identityPubB64,
          fingerprint
        })
        if (!trusted) {
          reject(1008, 'unknown device identity')
          return
        }
        if (
          typeof trusted.revokedAt === 'number' ||
          options.isDeviceRevoked?.(fingerprint, {
            deviceId: trusted.id,
            identityFingerprint
          })
        ) {
          reject(1008, 'device revoked')
          return
        }
        if (
          !trusted.identityPublicKeyB64 ||
          !constantTimeEquals(trusted.identityPublicKeyB64, identityPubB64)
        ) {
          reject(1008, 'device identity key mismatch')
          return
        }
        const verified = await verifyDeviceChallenge(
          trusted.identityPublicKeyB64,
          {
            hostId: options.hostId,
            roomId: hello.roomId,
            deviceId: trusted.id,
            ephemeralPublicKeyB64: hello.publicKeyB64,
            timestamp: hello.authTimestamp,
            nonce: hello.authNonce
          },
          hello.authSignatureB64
        )
        if (!verified) {
          reject(1008, 'device signature invalid')
          return
        }
        resolvedDeviceId = trusted.id
        hkdfContext = hello.authNonce
      } else {
        // Initial one-time QR pairing bootstrap
        if (!pairing || pairing.expiresAt <= Date.now()) {
          reject(1008, 'pairing required')
          return
        }
        if (
          hello.roomId !== pairing.roomId ||
          !constantTimeEquals(hello.pairingCode, pairing.pairingCode)
        ) {
          reject(1008, 'pairing rejected')
          return
        }
        if (
          options.isDeviceRevoked?.(fingerprint, {
            deviceId: resolvedDeviceId || undefined,
            identityFingerprint
          })
        ) {
          reject(1008, 'device revoked')
          return
        }
        // If mobile supplied an identity key during initial pairing, verify its proof-of-possession signature.
        if (
          identityPubB64 &&
          hello.authSignatureB64 &&
          hello.authNonce &&
          typeof hello.authTimestamp === 'number'
        ) {
          const popOk = await verifyDeviceChallenge(
            identityPubB64,
            {
              hostId: options.hostId,
              roomId: hello.roomId,
              deviceId: resolvedDeviceId || 'pending',
              ephemeralPublicKeyB64: hello.publicKeyB64,
              timestamp: hello.authTimestamp,
              nonce: hello.authNonce
            },
            hello.authSignatureB64
          )
          if (!popOk) {
            reject(1008, 'identity proof invalid')
            return
          }
        }
        const existingByIdentity = identityPubB64
          ? options.lookupTrustedDevice?.({ identityPublicKeyB64: identityPubB64 })
          : null
        if (existingByIdentity && typeof existingByIdentity.revokedAt === 'number') {
          reject(1008, 'device revoked')
          return
        }
        resolvedDeviceId = existingByIdentity?.id || resolvedDeviceId || `dev_${randomUUID()}`
        hkdfContext = pairing.pairingCode
      }

      // On persistent relay sockets, detach any prior mobile peer before re-handshaking.
      if (client) {
        clients.delete(client)
        options.onDeviceDisconnected?.({
          fingerprint: client.fingerprint,
          deviceId: client.deviceId
        })
        client = null
      }

      try {
        const sessionKey = await deriveCompanionSessionKey(
          activeHostKeyPair.privateKey,
          hello.publicKeyB64,
          hello.curve,
          hello.roomId,
          hkdfContext
        )
        if (socket.readyState !== 1) return
        if (
          options.isDeviceRevoked?.(fingerprint, {
            deviceId: resolvedDeviceId,
            identityFingerprint
          })
        ) {
          reject(1008, 'device revoked')
          return
        }
        const connected: ConnectedMobile = {
          socket,
          transport,
          sessionKey,
          deviceId: resolvedDeviceId,
          fingerprint,
          identityFingerprint,
          sendSeq: 0,
          subscribed: false,
          replayGuard: new CompanionReplayGuard(),
          sendChain: Promise.resolve(),
          recvChain: Promise.resolve()
        }
        client = connected
        clients.add(connected)
        const relayInfo = options.getRelayInfo?.()
        const ack: CompanionHelloAck = {
          kind: 'hello_ack',
          v: 1,
          curve: activeHostKeyPair.curve,
          publicKeyB64: activeHostKeyPair.publicKeyB64,
          deviceId: resolvedDeviceId,
          hostId: options.hostId,
          ...(relayInfo
            ? {
                relayRoomId: relayInfo.roomId,
                relayMobileToken: relayInfo.mobileToken,
                relayExpiresAt: relayInfo.expiresAt
              }
            : {})
        }
        socket.sendText(JSON.stringify(ack))
        const deviceName = sanitizeHelloMeta(hello.deviceName, 80)
        const devicePlatform = sanitizeHelloMeta(hello.devicePlatform, 32)
        options.onDevicePaired?.({
          deviceId: resolvedDeviceId,
          publicKeyB64: hello.publicKeyB64,
          fingerprint,
          ...(identityPubB64 ? { identityPublicKeyB64: identityPubB64 } : {}),
          ...(identityFingerprint ? { identityFingerprint } : {}),
          transport,
          ...(deviceName ? { deviceName } : {}),
          ...(devicePlatform ? { devicePlatform } : {})
        })
      } catch {
        reject(1008, 'handshake rejected')
      }
    }

    const onMessage = (data: Uint8Array): void => {
      try {
        const parsed = parseJson(data)
        if (!client || (transport === 'relay' && isHello(parsed))) {
          if (!isHello(parsed)) {
            reject(1008, 'pairing required')
            return
          }
          void startHandshake(parsed)
          return
        }
        if (!isCompanionEncryptedFrame(parsed)) {
          reject(1008, 'encrypted frame required')
          return
        }
        if (parsed.sender !== 'mobile') {
          reject(1008, 'reflected frame rejected')
          return
        }
        const activeClient = client
        activeClient.recvChain = activeClient.recvChain
          .then(async () => {
            if (!clients.has(activeClient)) return
            const payload = await decryptCompanionFrame(
              activeClient.sessionKey,
              parsed as CompanionEncryptedFrame,
              activeClient.replayGuard
            )
            void resolveRpc(activeClient, payload as unknown as CompanionRpcRequest)
          })
          .catch(() => reject(1008, 'invalid encrypted frame'))
      } catch {
        reject(1009, 'invalid frame')
      }
    }

    socket.onMessage(onMessage)
    socket.onClose(() => {
      if (client) {
        clients.delete(client)
        options.onDeviceDisconnected?.({
          fingerprint: client.fingerprint,
          deviceId: client.deviceId
        })
        client = null
      }
    })
  }

  return {
    setPairing(next) {
      pairing = next
    },
    setHostKeyPair(nextKeyPair) {
      activeHostKeyPair = nextKeyPair
    },
    attachSocket,
    getConnectedClientCount() {
      return clients.size
    },
    disconnectDevice(fingerprintOrDeviceId: string) {
      let disconnected = 0
      for (const connected of [...clients]) {
        if (
          connected.fingerprint !== fingerprintOrDeviceId &&
          connected.deviceId !== fingerprintOrDeviceId &&
          connected.identityFingerprint !== fingerprintOrDeviceId
        ) {
          continue
        }
        clients.delete(connected)
        connected.socket.close(1008, 'device revoked')
        disconnected += 1
      }
      return disconnected
    },
    publish(sessionId, type, payload) {
      const event: CompanionStreamEvent = {
        seq: ++eventSeq,
        sessionId,
        timestamp: Date.now(),
        type,
        payload
      }
      eventRing.push(event)
      broadcast(event)
      return event
    },
    closeAllClients() {
      for (const connected of [...clients]) {
        clients.delete(connected)
        connected.socket.close(1001, 'server closed')
      }
    }
  }
}

export async function startCompanionServer(
  options: CompanionServerOptions
): Promise<CompanionServerHandle> {
  const engine = createCompanionSessionEngine(options)
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (path === '/health') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*'
      })
      response.end(JSON.stringify({ ok: true, hostId: options.hostId, version: 1, running: true }))
      return
    }
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ ok: false, error: 'NOT_FOUND' }))
  })

  const upgradedSockets = new Set<import('node:net').Socket>()
  server.on('upgrade', (request, socket, head) => {
    const netSocket = socket as import('node:net').Socket
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (path !== '/companion') {
      netSocket.destroy()
      return
    }
    upgradedSockets.add(netSocket)
    netSocket.once('close', () => {
      upgradedSockets.delete(netSocket)
    })
    try {
      engine.attachSocket(upgradeCompanionWebSocket(request, netSocket, head), 'lan')
    } catch {
      upgradedSockets.delete(netSocket)
      netSocket.destroy()
    }
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.port, options.bindAddress ?? '127.0.0.1')
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : options.port
  const host =
    options.advertisedHost ??
    (options.bindAddress === '0.0.0.0' ? '127.0.0.1' : (options.bindAddress ?? '127.0.0.1'))
  options.onLog?.('Remote companion LAN server listening', { port })
  return {
    port,
    url: `ws://${host}:${port}/companion`,
    healthUrl: `http://${host}:${port}/health`,
    setPairing: (next) => engine.setPairing(next),
    setHostKeyPair: (next) => engine.setHostKeyPair(next),
    attachSocket: (socket, transport) => engine.attachSocket(socket, transport),
    disconnectDevice: (id) => engine.disconnectDevice(id),
    getConnectedClientCount: () => engine.getConnectedClientCount(),
    publish: (sessionId, type, payload) => engine.publish(sessionId, type, payload),
    closeAllClients: () => engine.closeAllClients(),
    async close() {
      engine.closeAllClients()
      for (const rawSocket of upgradedSockets) {
        rawSocket.destroy()
      }
      upgradedSockets.clear()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
