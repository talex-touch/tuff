import type { PairingPayload } from './types'
import { formatKeyFingerprint } from '@talex-touch/utils/remote-companion'
import { CompanionProtocolError } from './types'

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++)
    binary += String.fromCharCode(bytes[i]!)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/')
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
  const binary = atob(normalized + pad)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    out[i] = binary.charCodeAt(i)
  return out
}

export function encodePairingUri(payload: PairingPayload): string {
  const json = JSON.stringify(payload)
  const bytes = new TextEncoder().encode(json)
  return `tuff://pair?d=${bytesToBase64Url(bytes)}`
}

function validatePairingPayload(raw: unknown): PairingPayload {
  if (!raw || typeof raw !== 'object')
    throw new CompanionProtocolError('INVALID_PAIRING_PAYLOAD', 'Pairing payload must be a JSON object.')

  const data = raw as Record<string, unknown>
  if (data.v !== 1)
    throw new CompanionProtocolError('UNSUPPORTED_PAIRING_VERSION', `Unsupported pairing version: ${String(data.v)}`)

  const requiredStrings = ['hostId', 'hostName', 'platform', 'roomId', 'hostPublicKeyB64', 'pairingCode'] as const
  for (const field of requiredStrings) {
    if (typeof data[field] !== 'string' || !data[field].trim())
      throw new CompanionProtocolError('INVALID_PAIRING_FIELD', `Missing or invalid pairing field: ${field}`)
  }

  if (typeof data.expiresAt !== 'number' || !Number.isFinite(data.expiresAt))
    throw new CompanionProtocolError('INVALID_PAIRING_EXPIRY', 'Missing or invalid expiresAt timestamp.')

  if (data.lanUrl !== undefined && (typeof data.lanUrl !== 'string' || !data.lanUrl.trim()))
    throw new CompanionProtocolError('INVALID_LAN_URL', 'lanUrl must be a non-empty string when present.')

  if (data.relayUrl !== undefined && (typeof data.relayUrl !== 'string' || !data.relayUrl.trim()))
    throw new CompanionProtocolError('INVALID_RELAY_URL', 'relayUrl must be a non-empty string when present.')

  if (!data.lanUrl && !data.relayUrl)
    throw new CompanionProtocolError('MISSING_TRANSPORT_ENDPOINT', 'Pairing payload must include at least one of lanUrl or relayUrl.')

  return {
    v: 1,
    hostId: String(data.hostId).trim(),
    hostName: String(data.hostName).trim(),
    platform: String(data.platform).trim(),
    lanUrl: typeof data.lanUrl === 'string' ? data.lanUrl.trim() : undefined,
    relayUrl: typeof data.relayUrl === 'string' ? data.relayUrl.trim() : undefined,
    roomId: String(data.roomId).trim(),
    hostPublicKeyB64: String(data.hostPublicKeyB64).trim(),
    pairingCode: String(data.pairingCode).trim(),
    expiresAt: data.expiresAt,
  }
}

/**
 * Parses `tuff://pair?d=<base64url(JSON)>`, HTTPS universal link `?d=...`,
 * or raw base64url / JSON pairing payload pasted by the user.
 */
export function parsePairingUri(rawInput: string): PairingPayload {
  const trimmed = rawInput.trim()
  if (!trimmed)
    throw new CompanionProtocolError('EMPTY_PAIRING_INPUT', 'Pairing URI is empty.')

  let encoded = ''

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return validatePairingPayload(JSON.parse(trimmed))
    }
    catch (error) {
      if (error instanceof CompanionProtocolError)
        throw error
      throw new CompanionProtocolError('INVALID_PAIRING_JSON', 'Could not parse raw pairing JSON.')
    }
  }

  if (trimmed.startsWith('tuff://') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(trimmed)
    }
    catch {
      throw new CompanionProtocolError('INVALID_PAIRING_URI', 'Malformed pairing URI.')
    }
    if (parsedUrl.protocol === 'tuff:' && parsedUrl.hostname !== 'pair')
      throw new CompanionProtocolError('INVALID_PAIRING_URI', 'Pairing URI must start with tuff://pair.')

    encoded = parsedUrl.searchParams.get('d')?.trim() ?? ''
    if (!encoded)
      throw new CompanionProtocolError('MISSING_PAIRING_DATA', 'Pairing URI is missing required ?d= parameter.')
  }
  else {
    encoded = trimmed
  }

  try {
    const bytes = base64UrlToBytes(encoded)
    const json = new TextDecoder().decode(bytes)
    return validatePairingPayload(JSON.parse(json))
  }
  catch (error) {
    if (error instanceof CompanionProtocolError)
      throw error
    throw new CompanionProtocolError('INVALID_PAIRING_ENCODING', 'Failed to decode base64url pairing payload.')
  }
}

export function isPairingExpired(payload: PairingPayload, now = Date.now()): boolean {
  return payload.expiresAt <= now
}

export function buildRelayWebSocketUrl(relayUrl: string, roomId: string): string {
  const clean = relayUrl.replace(/\/+$/g, '')
  if (clean.includes(`/api/v1/companion/relay/${roomId}`))
    return clean
  if (clean.endsWith('/api/v1/companion/relay'))
    return `${clean}/${encodeURIComponent(roomId)}`
  const wsBase = clean.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
  return `${wsBase}/api/v1/companion/relay/${encodeURIComponent(roomId)}`
}

export async function computeKeyFingerprint(publicKeyB64: string): Promise<string> {
  const input = new TextEncoder().encode(publicKeyB64.trim())
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input)
    const bytes = new Uint8Array(digest).slice(0, 8)
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase())
    return `${hex[0]}${hex[1]} · ${hex[2]}${hex[3]} · ${hex[4]}${hex[5]} · ${hex[6]}${hex[7]}`
  }
  // Deterministic non-crypto fallback for constrained environments without subtle.digest.
  let hash = 0x811C9DC5
  for (let i = 0; i < input.length; i++) {
    hash ^= input[i]!
    hash = Math.imul(hash, 0x01000193)
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0').toUpperCase()
  return `${hex.slice(0, 4)} · ${hex.slice(4, 8)} · 0000 · 0001`
}

/**
 * Formats a base64url public key using the canonical `@talex-touch/utils/remote-companion`
 * fingerprint format (`XXXX-XXXX-XXXX-XXXX`) so desktop Settings and mobile Settings match exactly.
 */
export function formatHostKeyFingerprint(publicKeyB64: string): string {
  try {
    return formatKeyFingerprint(publicKeyB64.trim())
  }
  catch {
    return publicKeyB64.trim().slice(0, 19).toUpperCase()
  }
}
