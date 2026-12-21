export type CompanionPlatform = 'darwin' | 'win32' | 'linux'
export type CompanionSender = 'host' | 'mobile'

export interface PairingPayload {
  v: 1
  hostId: string
  hostName: string
  platform: CompanionPlatform
  lanUrl?: string
  relayUrl?: string
  relayToken?: string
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
const OFFICIAL_UNIVERSAL_LINK_HOST = 'tuff.tagzxia.com'
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/

export interface ParsePairingUriOptions {
  /** Allow returning expired payloads for UI preview only; callers must still block connecting. */
  allowExpired?: boolean
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (isLoopbackHost(normalized) || normalized.endsWith('.local')) return true
  if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized)
  if (!ipv4) return false
  const octets = ipv4.slice(1).map(Number)
  if (octets.some((octet) => octet < 0 || octet > 255)) return false
  const [a, b] = octets
  if (a === 10 || a === 127) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b! >= 16 && b! <= 31) return true
  if (a === 100 && b! >= 64 && b! <= 127) return true // RFC 6598 CGNAT (Tailscale / NetBird / ZeroTier P2P mesh)
  if (a === 169 && b === 254) return true
  return false
}

export function validateCompanionLanUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('PAIRING_PAYLOAD_INVALID_LANURL')
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error('PAIRING_PAYLOAD_INVALID_LANURL')
  }
  if (!isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('PAIRING_PAYLOAD_INVALID_LANURL')
  }
  return url
}

export function validateCompanionRelayUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('PAIRING_PAYLOAD_INVALID_RELAYURL')
  }
  const isSecure = parsed.protocol === 'wss:'
  const isLoopbackWs = parsed.protocol === 'ws:' && isLoopbackHost(parsed.hostname)
  if (!isSecure && !isLoopbackWs) {
    throw new Error('PAIRING_PAYLOAD_INVALID_RELAYURL')
  }
  return url
}

export function buildCompanionRelayUrl(
  relayUrl: string,
  roomId: string,
  role: CompanionSender,
  token: string
): string {
  const validated = validateCompanionRelayUrl(relayUrl.trim())
  const normalizedToken = token.trim()
  if (!normalizedToken) throw new Error('COMPANION_RELAY_TOKEN_MISSING')
  const parsed = new URL(validated)
  const cleanPath = parsed.pathname.replace(/\/+$/g, '')
  const encodedRoom = encodeURIComponent(roomId)
  if (!cleanPath.includes(`/api/v1/companion/relay/${encodedRoom}`) && !cleanPath.includes(`/api/v1/companion/relay/${roomId}`)) {
    if (cleanPath.endsWith('/api/v1/companion/relay')) {
      parsed.pathname = `${cleanPath}/${encodedRoom}`
    } else if (!cleanPath || cleanPath === '/') {
      parsed.pathname = `/api/v1/companion/relay/${encodedRoom}`
    }
  }
  parsed.searchParams.set('role', role)
  parsed.searchParams.set('token', normalizedToken)
  return parsed.toString()
}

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

function assertPairingPayload(value: unknown, options: ParsePairingUriOptions = {}): PairingPayload {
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
  if (value.lanUrl !== undefined) {
    payload.lanUrl = validateCompanionLanUrl(assertString(value.lanUrl, 'lanUrl', 2048))
  }
  if (value.relayUrl !== undefined) {
    payload.relayUrl = validateCompanionRelayUrl(assertString(value.relayUrl, 'relayUrl', 2048))
  }
  if (value.relayToken !== undefined) {
    payload.relayToken = assertString(value.relayToken, 'relayToken', 512)
  }
  if (!options.allowExpired && payload.expiresAt <= Date.now()) throw new Error('PAIRING_PAYLOAD_EXPIRED')
  return payload
}

export function encodePairingUri(payload: PairingPayload): string {
  const validated = assertPairingPayload(payload)
  const encoded = new TextEncoder().encode(JSON.stringify(validated))
  return `${PAIRING_URI_PREFIX}?d=${encodeBase64Url(encoded)}`
}

export function parsePairingUri(uri: string, options: ParsePairingUriOptions = {}): PairingPayload {
  if (typeof uri !== 'string' || uri.length > 8192) throw new Error('PAIRING_URI_INVALID')
  let parsed: URL
  try {
    parsed = new URL(uri.trim())
  } catch {
    throw new Error('PAIRING_URI_INVALID')
  }
  const isCustomScheme =
    parsed.protocol === 'tuff:' &&
    parsed.hostname === 'pair' &&
    (parsed.pathname === '' || parsed.pathname === '/')
  const isOfficialUniversalLink =
    parsed.protocol === 'https:' &&
    parsed.hostname === OFFICIAL_UNIVERSAL_LINK_HOST &&
    (parsed.pathname === '/pair' || parsed.pathname === '/pair/')
  if (!isCustomScheme && !isOfficialUniversalLink) {
    throw new Error('PAIRING_URI_INVALID_SCHEME')
  }
  const keys = [...parsed.searchParams.keys()]
  if (keys.length !== 1 || keys[0] !== 'd') throw new Error('PAIRING_URI_INVALID_QUERY')
  const encoded = parsed.searchParams.get('d')
  if (!encoded) throw new Error('PAIRING_URI_INVALID_DATA')
  try {
    return assertPairingPayload(JSON.parse(new TextDecoder().decode(decodeBase64Url(encoded))), options)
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
