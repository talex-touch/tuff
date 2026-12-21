/**
 * L057 & L070: MikoBot WebSocket multiplexing gateway client, Ed25519+X25519+AESGCM
 * remote pairing crypto (`nbpr1.`/`nbpc1.`), binary attachment uploader, reconnect
 * draft preservation, and 0-Hz event-driven ProactiveNudgeRouter.
 *
 * Key guarantees:
 * - Zero bare `fetch()` calls (uses Node `node:http`/`node:https` or injected transport).
 * - One-time `nbwt_*` token exchange via `/auth/token` using `local-secret` credential store.
 * - Multiplexes >= 16 concurrent `chat_id` streams over one WS connection.
 * - 10-minute `(chat_id, turn_id)` idempotency window + unacknowledged draft preservation across
 *   disconnect/reconnect with exponential backoff & automatic `attach` resubscription.
 * - Binary `/api/attachments` uploads (> 1 MiB) with SHA-256 verification.
 * - `ProactiveNudgeRouter` runs strictly event-driven (zero internal polling timers), with
 *   DND, quiet hours, fullscreen focus suppression, 10-min per-source coalescing, and 1-hr snooze.
 */

import type { IdleBudgetSnapshot, IdleBudgetState } from '../../../service/idle-budget-coordinator'
import { Buffer } from 'node:buffer'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify
} from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { createLogger } from '../../../utils/logger'
import type { IdleBudgetSource } from './tuffer-link-adapter'
import type { TufferCredentialStore } from './tuffer-credential-vault'
import {
  sanitizeOutboundText,
  TufferMikoError,
  TufferMikoErrorCode,
  type ProactiveNudgeEvent
} from './types'

const gwLog = createLogger('TufferMiko').child('MikoBotGateway')

export const MIKOBOT_IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000
export const MIKOBOT_DEFAULT_WS_PORT = 8765
export const MIKOBOT_DEFAULT_HEALTH_PORT = 18790

/* -------------------------------------------------------------------------- */
/* L057 / L072: Ed25519 + X25519 + AES-256-GCM Remote Pairing (`nbpr1./nbpc1.`) */
/* -------------------------------------------------------------------------- */

export interface PairingRequestPayload {
  v: 1
  requestId: string
  clientEphemeralX25519PubB64: string
  createdAt: number
  expiresAt: number
}

export interface PairingReceiptContent {
  requestId: string
  gatewayUrl: string
  healthUrl: string
  tokenIssueSecret: string
  hostEd25519Fingerprint: string
  instanceId: string
  protocolVersion: string
  issuedAt: number
  expiresAt: number
}

export interface PairingChallengeBundle {
  requestToken: string // `nbpr1.<base64url>`
  requestId: string
  clientPrivateKeyPem: string
  clientPublicKeyB64: string
  expiresAt: number
}

export function computeEd25519Fingerprint(publicKeyPemOrDer: string | Buffer): string {
  const pubKey = createPublicKey(publicKeyPemOrDer)
  const spkiDer = pubKey.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(spkiDer).digest('hex')
}

export class MikoBotRemotePairingCrypto {
  /**
   * Step A (Client / Tuff): Generates an ephemeral X25519 keypair and encodes an `nbpr1.` request.
   */
  static createPairingRequest(ttlMs = 5 * 60 * 1000, now = Date.now()): PairingChallengeBundle {
    const { publicKey, privateKey } = generateKeyPairSync('x25519')
    const pubDer = publicKey.export({ type: 'spki', format: 'der' })
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const requestId = randomUUID()
    const payload: PairingRequestPayload = {
      v: 1,
      requestId,
      clientEphemeralX25519PubB64: Buffer.from(pubDer).toString('base64url'),
      createdAt: now,
      expiresAt: now + ttlMs
    }
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
    return {
      requestToken: `nbpr1.${encoded}`,
      requestId,
      clientPrivateKeyPem: privPem,
      clientPublicKeyB64: payload.clientEphemeralX25519PubB64,
      expiresAt: payload.expiresAt
    }
  }

  /**
   * Step B (Host / MikoBot): Encrypts connection receipt with X25519 ECDH + HKDF-SHA256 + AES-256-GCM
   * and signs the envelope with the host's Ed25519 identity key (`nbpc1.<base64url>`).
   */
  static sealPairingReceipt(input: {
    requestToken: string
    hostEd25519PrivateKeyPem: string
    hostEd25519PublicKeyPem: string
    receipt: Omit<PairingReceiptContent, 'requestId' | 'hostEd25519Fingerprint'>
    now?: number
  }): string {
    const now = input.now ?? Date.now()
    if (!input.requestToken.startsWith('nbpr1.')) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'Pairing request must start with nbpr1.'
      )
    }
    const reqJson = Buffer.from(input.requestToken.slice('nbpr1.'.length), 'base64url').toString(
      'utf8'
    )
    const req = JSON.parse(reqJson) as PairingRequestPayload
    if (req.expiresAt <= now) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_EXPIRED,
        'Pairing request expired'
      )
    }

    const clientPub = createPublicKey({
      key: Buffer.from(req.clientEphemeralX25519PubB64, 'base64url'),
      format: 'der',
      type: 'spki'
    })
    const hostEph = generateKeyPairSync('x25519')
    const sharedSecret = diffieHellman({
      privateKey: hostEph.privateKey,
      publicKey: clientPub
    })
    const aesKey = Buffer.from(
      hkdfSync(
        'sha256',
        sharedSecret,
        Buffer.from(req.requestId, 'utf8'),
        Buffer.from('mikobot-pairing-v1'),
        32
      )
    )

    const hostFingerprint = computeEd25519Fingerprint(input.hostEd25519PublicKeyPem)
    const fullReceipt: PairingReceiptContent = {
      ...input.receipt,
      requestId: req.requestId,
      hostEd25519Fingerprint: hostFingerprint
    }

    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
    const plaintext = Buffer.from(JSON.stringify(fullReceipt), 'utf8')
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    aesKey.fill(0)

    const hostEphPubB64 = Buffer.from(
      hostEph.publicKey.export({ type: 'spki', format: 'der' })
    ).toString('base64url')
    const hostEdPubB64 = Buffer.from(
      createPublicKey(input.hostEd25519PublicKeyPem).export({ type: 'spki', format: 'der' })
    ).toString('base64url')

    const body = {
      v: 1,
      requestId: req.requestId,
      hostX25519PubB64: hostEphPubB64,
      hostEd25519PubB64: hostEdPubB64,
      ivB64: iv.toString('base64url'),
      tagB64: tag.toString('base64url'),
      ciphertextB64: ciphertext.toString('base64url')
    }
    const bodyBytes = Buffer.from(JSON.stringify(body), 'utf8')
    const signature = cryptoSign(null, bodyBytes, createPrivateKey(input.hostEd25519PrivateKeyPem))

    const envelope = {
      body,
      sigB64: signature.toString('base64url')
    }
    return `nbpc1.${Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')}`
  }

  /**
   * Step C (Client / Tuff): Verifies Ed25519 signature, optional pinned host fingerprint,
   * decrypts AES-256-GCM payload via X25519 ECDH, and checks expiry + requestId match.
   */
  static openPairingReceipt(input: {
    receiptToken: string
    expectedRequestId: string
    clientPrivateKeyPem: string
    pinnedHostFingerprint?: string
    now?: number
  }): PairingReceiptContent {
    const now = input.now ?? Date.now()
    if (!input.receiptToken.startsWith('nbpc1.')) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'Pairing receipt must start with nbpc1.'
      )
    }

    let envelope: {
      body: {
        v: number
        requestId: string
        hostX25519PubB64: string
        hostEd25519PubB64: string
        ivB64: string
        tagB64: string
        ciphertextB64: string
      }
      sigB64: string
    }
    try {
      const raw = Buffer.from(input.receiptToken.slice('nbpc1.'.length), 'base64url').toString(
        'utf8'
      )
      envelope = JSON.parse(raw)
    } catch {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'Malformed nbpc1 pairing receipt encoding'
      )
    }

    if (!envelope?.body || envelope.body.v !== 1 || !envelope.sigB64) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'Unsupported or incomplete nbpc1 pairing receipt'
      )
    }
    if (envelope.body.requestId !== input.expectedRequestId) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'Pairing receipt requestId mismatch'
      )
    }

    const hostEdPubDer = Buffer.from(envelope.body.hostEd25519PubB64, 'base64url')
    const hostEdPub = createPublicKey({ key: hostEdPubDer, format: 'der', type: 'spki' })
    const derivedFingerprint = createHash('sha256').update(hostEdPubDer).digest('hex')

    if (input.pinnedHostFingerprint) {
      const expected = input.pinnedHostFingerprint.trim().toLowerCase()
      if (
        expected.length !== 64 ||
        !timingSafeEqual(Buffer.from(derivedFingerprint, 'hex'), Buffer.from(expected, 'hex'))
      ) {
        throw new TufferMikoError(
          TufferMikoErrorCode.SIGNATURE_INVALID,
          'Pinned Ed25519 host fingerprint mismatch'
        )
      }
    }

    const bodyBytes = Buffer.from(JSON.stringify(envelope.body), 'utf8')
    const sigOk = cryptoVerify(
      null,
      bodyBytes,
      hostEdPub,
      Buffer.from(envelope.sigB64, 'base64url')
    )
    if (!sigOk) {
      throw new TufferMikoError(
        TufferMikoErrorCode.SIGNATURE_INVALID,
        'Ed25519 signature verification failed for pairing receipt'
      )
    }

    const hostX25519Pub = createPublicKey({
      key: Buffer.from(envelope.body.hostX25519PubB64, 'base64url'),
      format: 'der',
      type: 'spki'
    })
    const sharedSecret = diffieHellman({
      privateKey: createPrivateKey(input.clientPrivateKeyPem),
      publicKey: hostX25519Pub
    })
    const aesKey = Buffer.from(
      hkdfSync(
        'sha256',
        sharedSecret,
        Buffer.from(envelope.body.requestId, 'utf8'),
        Buffer.from('mikobot-pairing-v1'),
        32
      )
    )

    let decrypted: Buffer
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        aesKey,
        Buffer.from(envelope.body.ivB64, 'base64url')
      )
      decipher.setAuthTag(Buffer.from(envelope.body.tagB64, 'base64url'))
      decrypted = Buffer.concat([
        decipher.update(Buffer.from(envelope.body.ciphertextB64, 'base64url')),
        decipher.final()
      ])
    } catch {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_INVALID,
        'AES-GCM decryption failed for pairing receipt'
      )
    } finally {
      aesKey.fill(0)
    }

    const content = JSON.parse(decrypted.toString('utf8')) as PairingReceiptContent
    if (content.expiresAt <= now) {
      throw new TufferMikoError(
        TufferMikoErrorCode.PAIRING_RECEIPT_EXPIRED,
        'Pairing receipt has expired'
      )
    }
    if (content.hostEd25519Fingerprint !== derivedFingerprint) {
      throw new TufferMikoError(
        TufferMikoErrorCode.SIGNATURE_INVALID,
        'Receipt fingerprint claim does not match signing Ed25519 key'
      )
    }
    return content
  }
}

/* -------------------------------------------------------------------------- */
/* L057: MikoBot Multiplexing WebSocket Gateway Client                        */
/* -------------------------------------------------------------------------- */

export interface MikoBotHttpRequest {
  method: 'GET' | 'POST'
  url: string
  headers?: Record<string, string>
  body?: Buffer | string
  timeoutMs?: number
}

export interface MikoBotHttpResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}

export interface MikoBotHttpTransport {
  request(req: MikoBotHttpRequest): Promise<MikoBotHttpResponse>
}

/**
 * Node `http`/`https` transport (zero bare `fetch`, respects timeout & binary bodies).
 */
export class NodeMikoBotHttpTransport implements MikoBotHttpTransport {
  async request(req: MikoBotHttpRequest): Promise<MikoBotHttpResponse> {
    const parsed = new URL(req.url)
    const mod = parsed.protocol === 'https:' ? https : http
    return new Promise<MikoBotHttpResponse>((resolve, reject) => {
      const clientReq = mod.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: req.method,
          headers: req.headers,
          timeout: req.timeoutMs ?? 15_000
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => {
            const normalizedHeaders: Record<string, string> = {}
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === 'string') normalizedHeaders[k.toLowerCase()] = v
              else if (Array.isArray(v)) normalizedHeaders[k.toLowerCase()] = v.join(', ')
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: normalizedHeaders,
              body: Buffer.concat(chunks)
            })
          })
        }
      )
      clientReq.on('timeout', () => {
        clientReq.destroy(new Error('HTTP request timed out'))
      })
      clientReq.on('error', (err) => reject(err))
      if (req.body !== undefined) {
        clientReq.write(req.body)
      }
      clientReq.end()
    })
  }
}

export type MikoBotWsClientFrame =
  | { type: 'new_chat'; chat_id: string; project_id?: string }
  | { type: 'attach'; chat_id: string }
  | { type: 'fork_chat'; source_chat_id: string; chat_id: string }
  | {
      type: 'message'
      chat_id: string
      turn_id: string
      text: string
      attachment_ids?: string[]
    }

export type MikoBotWsServerFrame =
  | { type: 'message_accepted'; chat_id: string; turn_id: string }
  | { type: 'delta'; chat_id: string; turn_id: string; text: string }
  | { type: 'reasoning_delta'; chat_id: string; turn_id: string; text: string }
  | { type: 'stream_end'; chat_id: string; turn_id: string; status: 'completed' | 'failed' }
  | { type: 'nudge'; event: ProactiveNudgeEvent }
  | { type: 'error'; chat_id?: string; code: string; message: string }

export interface MikoBotWsConnection {
  send(frame: MikoBotWsClientFrame): void
  onFrame(listener: (frame: MikoBotWsServerFrame) => void): void
  onClose(listener: (reason?: string) => void): void
  close(): Promise<void> | void
}

export type MikoBotWsConnector = (input: {
  wsUrl: string
  oneTimeToken: string
}) => Promise<MikoBotWsConnection>

export interface MikoBotHealthStatus {
  ok: boolean
  version: string
  protocolVersion: string
  uptimeSec?: number
}

export interface UploadedAttachmentReceipt {
  attachmentId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  sha256: string
}

export interface PendingTurnDraft {
  chatId: string
  turnId: string
  text: string
  attachmentIds?: string[]
  createdAt: number
}

export class MikoBotGatewayClient {
  private readonly httpTransport: MikoBotHttpTransport
  private readonly wsConnector: MikoBotWsConnector
  private readonly now: () => number
  private readonly attachedChats = new Set<string>()
  private readonly unackedDrafts = new Map<string, PendingTurnDraft>()
  private readonly seenTurnIds = new Map<string, number>() // key: `${chatId}:${turnId}` -> timestamp
  private readonly frameListeners = new Set<(frame: MikoBotWsServerFrame) => void>()
  private readonly nudgeListeners = new Set<(event: ProactiveNudgeEvent) => void>()

  private ws: MikoBotWsConnection | null = null
  private connected = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private readonly options: {
      baseHttpUrl: string
      healthUrl?: string
      wsUrl: string
      secretStore: TufferCredentialStore
      tokenSecretKey: string
      httpTransport?: MikoBotHttpTransport
      wsConnector: MikoBotWsConnector
      now?: () => number
      baseReconnectDelayMs?: number
      maxReconnectDelayMs?: number
    }
  ) {
    this.httpTransport = options.httpTransport ?? new NodeMikoBotHttpTransport()
    this.wsConnector = options.wsConnector
    this.now = options.now ?? (() => Date.now())
  }

  isConnected(): boolean {
    return this.connected
  }

  getAttachedChatIds(): string[] {
    return [...this.attachedChats]
  }

  getPendingDrafts(): PendingTurnDraft[] {
    return [...this.unackedDrafts.values()]
  }

  onFrame(listener: (frame: MikoBotWsServerFrame) => void): () => void {
    this.frameListeners.add(listener)
    return () => this.frameListeners.delete(listener)
  }

  onNudge(listener: (event: ProactiveNudgeEvent) => void): () => void {
    this.nudgeListeners.add(listener)
    return () => this.nudgeListeners.delete(listener)
  }

  async probeHealth(): Promise<MikoBotHealthStatus> {
    const url = this.options.healthUrl ?? `${this.options.baseHttpUrl.replace(/\/$/, '')}/health`
    const res = await this.httpTransport.request({ method: 'GET', url, timeoutMs: 5_000 })
    if (res.status < 200 || res.status >= 300) {
      throw new TufferMikoError(
        TufferMikoErrorCode.TRANSPORT_UNAVAILABLE,
        `MikoBot health probe returned HTTP ${res.status}`
      )
    }
    const parsed = JSON.parse(res.body.toString('utf8')) as Partial<MikoBotHealthStatus>
    return {
      ok: parsed.ok !== false,
      version: parsed.version ?? '0.9.2',
      protocolVersion: parsed.protocolVersion ?? '1.0.0',
      uptimeSec: parsed.uptimeSec
    }
  }

  /**
   * Exchanges stored `tokenIssueSecret` (from `local-secret`) at `POST /auth/token`
   * for a single-use `nbwt_*` WebSocket token.
   */
  async exchangeOneTimeWsToken(): Promise<string> {
    const issueSecret = await this.options.secretStore.get(this.options.tokenSecretKey)
    if (!issueSecret) {
      throw new TufferMikoError(
        TufferMikoErrorCode.UNAUTHORIZED,
        'Missing MikoBot tokenIssueSecret in local-secret store'
      )
    }
    const url = `${this.options.baseHttpUrl.replace(/\/$/, '')}/auth/token`
    const res = await this.httpTransport.request({
      method: 'POST',
      url,
      headers: {
        Authorization: `Bearer ${issueSecret}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ scope: 'ws-multiplex' })
    })
    if (res.status !== 200) {
      throw new TufferMikoError(
        TufferMikoErrorCode.UNAUTHORIZED,
        `MikoBot /auth/token rejected with HTTP ${res.status}`
      )
    }
    const data = JSON.parse(res.body.toString('utf8')) as { token?: string }
    if (!data.token || !data.token.startsWith('nbwt_')) {
      throw new TufferMikoError(
        TufferMikoErrorCode.UNAUTHORIZED,
        'MikoBot /auth/token did not return an nbwt_* one-time token'
      )
    }
    return data.token
  }

  async connect(): Promise<void> {
    if (this.disposed) return
    const oneTimeToken = await this.exchangeOneTimeWsToken()
    const conn = await this.wsConnector({
      wsUrl: this.options.wsUrl,
      oneTimeToken
    })
    this.ws = conn
    this.connected = true
    this.reconnectAttempts = 0

    conn.onFrame((frame) => {
      this.handleInboundFrame(frame)
    })
    conn.onClose((reason) => {
      this.connected = false
      this.ws = null
      gwLog.info(`MikoBot WS disconnected: ${reason ?? 'closed'}`)
      if (!this.disposed) {
        this.scheduleReconnect()
      }
    })

    // Re-attach all active multiplexed chat_ids and flush any preserved unacknowledged drafts.
    for (const chatId of this.attachedChats) {
      conn.send({ type: 'attach', chat_id: chatId })
    }
    for (const draft of this.unackedDrafts.values()) {
      conn.send({
        type: 'message',
        chat_id: draft.chatId,
        turn_id: draft.turnId,
        text: draft.text,
        attachment_ids: draft.attachmentIds
      })
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || this.disposed) return
    const base = this.options.baseReconnectDelayMs ?? 200
    const cap = this.options.maxReconnectDelayMs ?? 2_000
    const delay = Math.min(cap, base * 2 ** Math.min(this.reconnectAttempts, 5))
    this.reconnectAttempts += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.disposed) return
      void this.connect().catch((err) => {
        gwLog.warn('MikoBot WS reconnect attempt failed', { error: err })
        if (!this.disposed) this.scheduleReconnect()
      })
    }, delay)
  }

  private handleInboundFrame(frame: MikoBotWsServerFrame): void {
    if (frame.type === 'message_accepted') {
      const key = `${frame.chat_id}:${frame.turn_id}`
      this.unackedDrafts.delete(key)
    }
    if (frame.type === 'nudge') {
      for (const listener of this.nudgeListeners) {
        listener(frame.event)
      }
    }
    for (const listener of this.frameListeners) {
      listener(frame)
    }
  }

  private pruneExpiredIdempotency(): void {
    const cutoff = this.now() - MIKOBOT_IDEMPOTENCY_WINDOW_MS
    for (const [key, ts] of this.seenTurnIds.entries()) {
      if (ts < cutoff) this.seenTurnIds.delete(key)
    }
  }

  openChat(chatId: string, projectId?: string): void {
    this.attachedChats.add(chatId)
    if (this.ws && this.connected) {
      this.ws.send({
        type: 'new_chat',
        chat_id: chatId,
        ...(projectId ? { project_id: projectId } : {})
      })
    }
  }

  attachChat(chatId: string): void {
    this.attachedChats.add(chatId)
    if (this.ws && this.connected) {
      this.ws.send({ type: 'attach', chat_id: chatId })
    }
  }

  forkChat(sourceChatId: string, newChatId: string): void {
    this.attachedChats.add(newChatId)
    if (this.ws && this.connected) {
      this.ws.send({ type: 'fork_chat', source_chat_id: sourceChatId, chat_id: newChatId })
    }
  }

  /**
   * Sends a message turn with 10-minute `(chat_id, turn_id)` idempotency deduplication.
   * Preserves the draft until `message_accepted` arrives so network drops never lose user input.
   */
  sendMessage(input: { chatId: string; turnId: string; text: string; attachmentIds?: string[] }): {
    dispatched: boolean
    deduplicated: boolean
    bufferedAsDraft: boolean
  } {
    this.pruneExpiredIdempotency()
    const key = `${input.chatId}:${input.turnId}`
    if (this.seenTurnIds.has(key)) {
      return { dispatched: false, deduplicated: true, bufferedAsDraft: false }
    }

    const nowMs = this.now()
    this.seenTurnIds.set(key, nowMs)
    this.attachedChats.add(input.chatId)
    this.unackedDrafts.set(key, {
      chatId: input.chatId,
      turnId: input.turnId,
      text: input.text,
      attachmentIds: input.attachmentIds,
      createdAt: nowMs
    })

    if (this.ws && this.connected) {
      this.ws.send({
        type: 'message',
        chat_id: input.chatId,
        turn_id: input.turnId,
        text: input.text,
        attachment_ids: input.attachmentIds
      })
      return { dispatched: true, deduplicated: false, bufferedAsDraft: true }
    }
    return { dispatched: false, deduplicated: false, bufferedAsDraft: true }
  }

  /**
   * Binary HTTP upload to `POST /api/attachments` supporting payloads > 1 MiB.
   */
  async uploadBinaryAttachment(input: {
    fileName: string
    mimeType: string
    data: Buffer
  }): Promise<UploadedAttachmentReceipt> {
    const oneTimeToken = await this.exchangeOneTimeWsToken()
    const sha256 = createHash('sha256').update(input.data).digest('hex')
    const url = `${this.options.baseHttpUrl.replace(/\/$/, '')}/api/attachments`
    const res = await this.httpTransport.request({
      method: 'POST',
      url,
      headers: {
        Authorization: `Bearer ${oneTimeToken}`,
        'Content-Type': input.mimeType,
        'X-File-Name': encodeURIComponent(input.fileName),
        'X-Content-SHA256': sha256,
        'Content-Length': String(input.data.byteLength)
      },
      body: input.data,
      timeoutMs: 30_000
    })
    if (res.status < 200 || res.status >= 300) {
      throw new TufferMikoError(
        TufferMikoErrorCode.ATTACHMENT_REJECTED,
        `MikoBot /api/attachments rejected upload (${res.status})`
      )
    }
    const body = JSON.parse(res.body.toString('utf8')) as {
      attachment_id?: string
      attachmentId?: string
    }
    const attachmentId = body.attachment_id ?? body.attachmentId
    if (!attachmentId) {
      throw new TufferMikoError(
        TufferMikoErrorCode.ATTACHMENT_REJECTED,
        'MikoBot /api/attachments response missing attachment_id'
      )
    }
    return {
      attachmentId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.data.byteLength,
      sha256
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.connected = false
    const conn = this.ws
    this.ws = null
    await conn?.close()
    this.frameListeners.clear()
    this.nudgeListeners.clear()
  }
}

/* -------------------------------------------------------------------------- */
/* L070: Event-Driven Proactive Nudge Router (0 Hz Idle Energy Guard)         */
/* -------------------------------------------------------------------------- */

export interface ProactiveNudgePolicy {
  dndEnabled: boolean
  fullscreenFocusActive: boolean
  /** Quiet hours in local 24h [startHour, endHour), supports wraparound e.g. 23..7. */
  quietHours?: { startHour: number; endHour: number } | null
  coalesceWindowMs: number
}

export interface DeliveredNudge {
  event: ProactiveNudgeEvent
  coalescedCount: number
  deliveredAt: number
}

export type NudgeDispatchDecision =
  | { status: 'delivered'; nudge: DeliveredNudge }
  | { status: 'dropped_non_actionable' }
  | { status: 'suppressed_dnd' }
  | { status: 'suppressed_quiet_hours' }
  | { status: 'suppressed_fullscreen' }
  | { status: 'suppressed_snoozed' }
  | { status: 'coalesced'; coalescedCount: number }
  | { status: 'deferred_idle_budget' }

/**
 * Strictly event-driven router for MikoBot Cron / HEARTBEAT.md / LocalTrigger events.
 * Zero internal timers (`setInterval`/`setTimeout`), guaranteeing 0 Hz wakeup overhead.
 */
export class ProactiveNudgeRouter {
  private policy: ProactiveNudgePolicy
  private budgetState: IdleBudgetState = 'active'
  private unsubBudget: (() => void) | null = null
  private readonly now: () => number
  private readonly lastDeliveredBySource = new Map<string, { at: number; count: number }>()
  private readonly snoozedUntilBySource = new Map<string, number>()
  private readonly deferredQueue: ProactiveNudgeEvent[] = []
  private readonly listeners = new Set<(nudge: DeliveredNudge) => void>()

  constructor(
    options: {
      policy?: Partial<ProactiveNudgePolicy>
      idleBudget?: IdleBudgetSource
      now?: () => number
    } = {}
  ) {
    this.now = options.now ?? (() => Date.now())
    this.policy = {
      dndEnabled: options.policy?.dndEnabled ?? false,
      fullscreenFocusActive: options.policy?.fullscreenFocusActive ?? false,
      quietHours: options.policy?.quietHours ?? null,
      coalesceWindowMs: options.policy?.coalesceWindowMs ?? 10 * 60 * 1000
    }
    if (options.idleBudget) {
      this.budgetState = options.idleBudget.getSnapshot().state
      this.unsubBudget = options.idleBudget.subscribe((snap: IdleBudgetSnapshot) => {
        const wasPaused =
          this.budgetState === 'background-hidden' || this.budgetState === 'system-suspended'
        this.budgetState = snap.state
        if (
          wasPaused &&
          this.budgetState !== 'background-hidden' &&
          this.budgetState !== 'system-suspended'
        ) {
          this.flushDeferred()
        }
      })
    }
  }

  onNudgeDelivered(listener: (nudge: DeliveredNudge) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  updatePolicy(patch: Partial<ProactiveNudgePolicy>): void {
    this.policy = { ...this.policy, ...patch }
  }

  snoozeSource(sourceKey: string, durationMs = 60 * 60 * 1000): void {
    this.snoozedUntilBySource.set(sourceKey, this.now() + durationMs)
  }

  getDeferredCount(): number {
    return this.deferredQueue.length
  }

  private isInQuietHours(nowMs: number): boolean {
    const qh = this.policy.quietHours
    if (!qh) return false
    const hour = new Date(nowMs).getHours()
    if (qh.startHour === qh.endHour) return false
    if (qh.startHour < qh.endHour) {
      return hour >= qh.startHour && hour < qh.endHour
    }
    return hour >= qh.startHour || hour < qh.endHour
  }

  route(rawEvent: ProactiveNudgeEvent): NudgeDispatchDecision {
    if (!rawEvent.actionable) {
      return { status: 'dropped_non_actionable' }
    }
    const nowMs = this.now()
    if (this.policy.dndEnabled) return { status: 'suppressed_dnd' }
    if (this.policy.fullscreenFocusActive) return { status: 'suppressed_fullscreen' }
    if (this.isInQuietHours(nowMs)) return { status: 'suppressed_quiet_hours' }

    const snoozedUntil = this.snoozedUntilBySource.get(rawEvent.sourceKey) ?? 0
    if (snoozedUntil > nowMs) {
      return { status: 'suppressed_snoozed' }
    }

    const prev = this.lastDeliveredBySource.get(rawEvent.sourceKey)
    if (prev && nowMs - prev.at < this.policy.coalesceWindowMs) {
      prev.count += 1
      return { status: 'coalesced', coalescedCount: prev.count }
    }

    const sanitized: ProactiveNudgeEvent = {
      ...rawEvent,
      title: sanitizeOutboundText(rawEvent.title).text,
      summary: sanitizeOutboundText(rawEvent.summary).text
    }

    if (this.budgetState === 'background-hidden' || this.budgetState === 'system-suspended') {
      if (this.deferredQueue.length < 32) {
        this.deferredQueue.push(sanitized)
      }
      return { status: 'deferred_idle_budget' }
    }

    this.lastDeliveredBySource.set(sanitized.sourceKey, { at: nowMs, count: 1 })
    const delivered: DeliveredNudge = {
      event: sanitized,
      coalescedCount: 1,
      deliveredAt: nowMs
    }
    for (const listener of this.listeners) {
      listener(delivered)
    }
    return { status: 'delivered', nudge: delivered }
  }

  flushDeferred(): DeliveredNudge[] {
    if (this.budgetState === 'background-hidden' || this.budgetState === 'system-suspended') {
      return []
    }
    const items = this.deferredQueue.splice(0, this.deferredQueue.length)
    const delivered: DeliveredNudge[] = []
    for (const item of items) {
      const res = this.route(item)
      if (res.status === 'delivered') {
        delivered.push(res.nudge)
      }
    }
    return delivered
  }

  dispose(): void {
    this.unsubBudget?.()
    this.unsubBudget = null
    this.listeners.clear()
    this.deferredQueue.length = 0
  }
}
