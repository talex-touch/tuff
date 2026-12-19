export type CompanionPlatform = 'darwin' | 'win32' | 'linux'
export type CompanionSender = 'host' | 'mobile'

export interface PairingPayload {
  v: 1
  hostId: string
  hostName: string
  platform: CompanionPlatform
  lanUrl?: string
  relayUrl?: string
  roomId: string
  hostPublicKeyB64: string
  pairingCode: string
  expiresAt: number
}

export interface CompanionSessionSummary {
  id: string
  title: string
  role: 'lead' | 'worker' | 'peer'
  executorProfileId: string
  executorKind: string
  status: 'idle' | 'working' | 'waiting_human' | 'completed' | 'failed'
  parentSessionId?: string
  worktreeBranch?: string
  projectName?: string
  updatedAt: number
  lastMessagePreview?: string
  unreadInboxCount: number
}

export interface CompanionStreamEvent {
  seq: number
  sessionId: string
  timestamp: number
  type:
    | 'message_delta'
    | 'message_complete'
    | 'thinking_delta'
    | 'tool_call'
    | 'tool_result'
    | 'diff_summary'
    | 'status_change'
    | 'inbox_created'
    | 'inbox_resolved'
    | 'error'
  payload: Record<string, unknown>
}

export interface CompanionInboxItem {
  id: string
  sessionId: string
  sessionTitle: string
  taskId?: string
  kind: 'permission_approval' | 'human_question' | 'budget_escalation' | 'secret_vault_handoff'
  status: 'pending' | 'answered' | 'withdrawn' | 'expired'
  title: string
  summary: string
  command?: string
  cwd?: string
  riskLevel?: 'low' | 'medium' | 'high'
  options?: Array<{ id: string; label: string; description?: string }>
  multiple?: boolean
  desktopOnly?: boolean
  createdAt: number
}

export type CompanionRpcMethod =
  | 'host.info'
  | 'sessions.list'
  | 'sessions.read'
  | 'sessions.subscribe'
  | 'sessions.send'
  | 'sessions.create'
  | 'sessions.cancel'
  | 'inbox.list'
  | 'inbox.resolve'
  | 'notes.quickCapture'

export interface CompanionEncryptedFrame {
  v: 1
  iv: string
  ct: string
  seq: number
  sender: CompanionSender
}

export interface CompanionRpcRequest {
  kind: 'rpc_request'
  id: string
  method: CompanionRpcMethod
  params: Record<string, unknown>
}

export interface CompanionRpcResponse {
  kind: 'rpc_response'
  id: string
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
}

export interface CompanionEventEnvelope {
  kind: 'stream_event'
  event: CompanionStreamEvent
}

export interface CompanionHello {
  kind: 'hello'
  v: 1
  roomId: string
  pairingCode: string
  curve: 'X25519' | 'P-256'
  publicKeyB64: string
  sender: CompanionSender
}

export interface CompanionHelloAck {
  kind: 'hello_ack'
  v: 1
  curve: 'X25519' | 'P-256'
  publicKeyB64: string
}

const PAIRING_URI_PREFIX = 'tuff://pair'
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeBase64Url(value: string): Uint8Array {
  if (!BASE64URL_PATTERN.test(value)) throw new Error('PAIRING_URI_INVALID_BASE64')
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function assertString(value: unknown, field: string, maxLength = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new Error(`PAIRING_PAYLOAD_INVALID_${field.toUpperCase()}`)
  }
  return value
}

function assertPairingPayload(value: unknown): PairingPayload {
  if (!isRecord(value) || value.v !== 1) throw new Error('PAIRING_PAYLOAD_INVALID_VERSION')
  const platform = value.platform
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') {
    throw new Error('PAIRING_PAYLOAD_INVALID_PLATFORM')
  }
  const payload: PairingPayload = {
    v: 1,
    hostId: assertString(value.hostId, 'hostId'),
    hostName: assertString(value.hostName, 'hostName'),
    platform,
    roomId: assertString(value.roomId, 'roomId'),
    hostPublicKeyB64: assertString(value.hostPublicKeyB64, 'hostPublicKeyB64', 4096),
    pairingCode: assertString(value.pairingCode, 'pairingCode', 128),
    expiresAt: value.expiresAt as number
  }
  if (!IDENTIFIER_PATTERN.test(payload.hostId) || !IDENTIFIER_PATTERN.test(payload.roomId)) {
    throw new Error('PAIRING_PAYLOAD_INVALID_IDENTIFIER')
  }
  if (!Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= 0) {
    throw new Error('PAIRING_PAYLOAD_INVALID_EXPIRY')
  }
  for (const field of ['lanUrl', 'relayUrl'] as const) {
    if (value[field] !== undefined) payload[field] = assertString(value[field], field, 2048)
  }
  if (payload.expiresAt <= Date.now()) throw new Error('PAIRING_PAYLOAD_EXPIRED')
  return payload
}

export function encodePairingUri(payload: PairingPayload): string {
  const validated = assertPairingPayload(payload)
  const encoded = new TextEncoder().encode(JSON.stringify(validated))
  return `${PAIRING_URI_PREFIX}?d=${encodeBase64Url(encoded)}`
}

export function parsePairingUri(uri: string): PairingPayload {
  if (typeof uri !== 'string' || uri.length > 8192) throw new Error('PAIRING_URI_INVALID')
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch {
    throw new Error('PAIRING_URI_INVALID')
  }
  if (parsed.protocol !== 'tuff:' || parsed.hostname !== 'pair' || (parsed.pathname !== '' && parsed.pathname !== '/')) {
    throw new Error('PAIRING_URI_INVALID_SCHEME')
  }
  const keys = [...parsed.searchParams.keys()]
  if (keys.length !== 1 || keys[0] !== 'd') throw new Error('PAIRING_URI_INVALID_QUERY')
  const encoded = parsed.searchParams.get('d')
  if (!encoded) throw new Error('PAIRING_URI_INVALID_DATA')
  try {
    return assertPairingPayload(JSON.parse(new TextDecoder().decode(decodeBase64Url(encoded))))
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('PAIRING_')) throw error
    throw new Error('PAIRING_URI_INVALID_DATA')
  }
}

export function isCompanionEncryptedFrame(value: unknown): value is CompanionEncryptedFrame {
  const sequence = isRecord(value) ? value.seq : undefined
  return (
    isRecord(value) &&
    value.v === 1 &&
    typeof value.iv === 'string' &&
    BASE64URL_PATTERN.test(value.iv) &&
    typeof value.ct === 'string' &&
    BASE64URL_PATTERN.test(value.ct) &&
    typeof sequence === 'number' &&
    Number.isSafeInteger(sequence) &&
    sequence > 0 &&
    (value.sender === 'host' || value.sender === 'mobile')
  )
}
