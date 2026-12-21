import type {
  PairingPayload as SharedPairingPayload,
  ParsePairingUriOptions,
} from '@talex-touch/utils/remote-companion'
import type { PairingPayload } from './types'
import {
  buildCompanionRelayUrl,
  encodePairingUri as encodeSharedPairingUri,
  formatKeyFingerprint,
  parsePairingUri as parseSharedPairingUri,
  validateCompanionLanUrl,
  validateCompanionRelayUrl,
} from '@talex-touch/utils/remote-companion'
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

function normalizeSharedPlatform(platform: string): SharedPairingPayload['platform'] {
  const normalized = platform.trim().toLowerCase()
  if (normalized === 'darwin' || normalized === 'macos')
    return 'darwin'
  if (normalized === 'win32' || normalized === 'windows')
    return 'win32'
  if (normalized === 'linux')
    return 'linux'
  throw new CompanionProtocolError('PAIRING_PAYLOAD_INVALID_PLATFORM', `Unsupported host platform: ${platform}`)
}

function toProtocolError(error: unknown): CompanionProtocolError {
  if (error instanceof CompanionProtocolError)
    return error
  const raw = error instanceof Error ? error.message : String(error)
  return new CompanionProtocolError(raw || 'INVALID_PAIRING_URI', raw || 'Malformed pairing URI.')
}

export function encodePairingUri(payload: PairingPayload): string {
  if (!payload.lanUrl && !payload.relayUrl) {
    throw new CompanionProtocolError(
      'MISSING_TRANSPORT_ENDPOINT',
      'Pairing payload must include at least one of lanUrl or relayUrl.',
    )
  }
  try {
    const normalized: SharedPairingPayload = {
      v: 1,
      hostId: payload.hostId.trim(),
      hostName: payload.hostName.trim(),
      platform: normalizeSharedPlatform(String(payload.platform)),
      ...(payload.lanUrl ? { lanUrl: payload.lanUrl.trim() } : {}),
      ...(payload.relayUrl ? { relayUrl: payload.relayUrl.trim() } : {}),
      ...(payload.relayToken ? { relayToken: payload.relayToken.trim() } : {}),
      roomId: payload.roomId.trim(),
      hostPublicKeyB64: payload.hostPublicKeyB64.trim(),
      pairingCode: payload.pairingCode.trim(),
      expiresAt: payload.expiresAt,
    }
    return encodeSharedPairingUri(normalized)
  }
  catch (error) {
    throw toProtocolError(error)
  }
}

/**
 * Strictly parses `tuff://pair?d=<base64url(JSON)>` or the official universal link
 * `https://tuff.tagzxia.com/pair?d=<base64url(JSON)>` via the canonical
 * `@talex-touch/utils/remote-companion` parser. Rejects raw JSON, raw base64,
 * non-official origins, non-private LAN URLs, and insecure non-loopback relay URLs.
 */
export function parsePairingUri(rawInput: string, options: ParsePairingUriOptions = {}): PairingPayload {
  const trimmed = rawInput.trim()
  if (!trimmed)
    throw new CompanionProtocolError('EMPTY_PAIRING_INPUT', 'Pairing URI is empty.')

  let parsed: SharedPairingPayload
  try {
    parsed = parseSharedPairingUri(trimmed, options)
  }
  catch (error) {
    throw toProtocolError(error)
  }

  if (!parsed.lanUrl && !parsed.relayUrl) {
    throw new CompanionProtocolError(
      'MISSING_TRANSPORT_ENDPOINT',
      'Pairing payload must include at least one of lanUrl or relayUrl.',
    )
  }

  return parsed
}

export interface ExtractedPairingQuery {
  uri: string
  autoConnect: boolean
}

/**
 * Extracts a canonical pairing URI from either:
 * - Direct deep link / universal link (`tuff://pair?d=...` or `https://tuff.tagzxia.com/pair?d=...`)
 * - App URL / query string containing `?d=<base64url>` (e.g. `/pair?d=...`)
 * - App URL / query string containing `?pairUri=<encoded-uri>` (auto-connects only with `autoConnect=1|true`)
 */
export function extractPairingUriFromUrl(urlOrSearch: string): ExtractedPairingQuery | null {
  const trimmed = urlOrSearch.trim()
  if (!trimmed)
    return null

  let parsedUrl: URL
  try {
    if (trimmed.startsWith('?')) {
      parsedUrl = new URL(`https://tuff.tagzxia.com/pair${trimmed}`)
    }
    else if (trimmed.startsWith('/')) {
      parsedUrl = new URL(`https://tuff.tagzxia.com${trimmed}`)
    }
    else {
      parsedUrl = new URL(trimmed)
    }
  }
  catch {
    return null
  }

  const params = parsedUrl.searchParams
  const rawAutoConnect = params.get('autoConnect')?.trim().toLowerCase()
  const explicitDisableAutoConnect = rawAutoConnect === '0' || rawAutoConnect === 'false'
  const explicitEnableAutoConnect = rawAutoConnect === '1' || rawAutoConnect === 'true'

  const pairUri = params.get('pairUri')?.trim()
  if (pairUri) {
    return {
      uri: pairUri,
      autoConnect: explicitEnableAutoConnect,
    }
  }

  const encodedData = params.get('d')?.trim()
  if (encodedData) {
    const isCanonicalScheme = parsedUrl.protocol === 'tuff:' && parsedUrl.hostname === 'pair'
    const isOfficialUniversalLink = parsedUrl.protocol === 'https:'
      && parsedUrl.hostname === 'tuff.tagzxia.com'
      && (parsedUrl.pathname === '/pair' || parsedUrl.pathname === '/pair/')
    const canonicalUri = isCanonicalScheme || isOfficialUniversalLink
      ? `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname === '/' ? '' : parsedUrl.pathname}?d=${encodeURIComponent(encodedData)}`
      : `tuff://pair?d=${encodeURIComponent(encodedData)}`
    return {
      uri: canonicalUri,
      autoConnect: !explicitDisableAutoConnect,
    }
  }

  return null
}

export function isPairingExpired(payload: PairingPayload, now = Date.now()): boolean {
  return payload.expiresAt <= now
}

export function assertValidLanUrl(url: string): string {
  try {
    return validateCompanionLanUrl(url.trim())
  }
  catch (error) {
    throw toProtocolError(error)
  }
}

export function assertValidRelayUrl(url: string): string {
  try {
    return validateCompanionRelayUrl(url.trim())
  }
  catch (error) {
    throw toProtocolError(error)
  }
}

/**
 * Normalizes a strictly validated `wss://` (or loopback `ws://`) relay URL to
 * `/api/v1/companion/relay/<roomId>` and appends `?role=mobile&token=...` when a
 * relay membership token is supplied. Never silently rewrites `http://` to `ws://`.
 */
export function buildRelayWebSocketUrl(relayUrl: string, roomId: string, relayToken?: string): string {
  const validated = assertValidRelayUrl(relayUrl)
  if (relayToken !== undefined) {
    try {
      return buildCompanionRelayUrl(validated, roomId, 'mobile', relayToken)
    }
    catch (error) {
      throw toProtocolError(error)
    }
  }
  const parsed = new URL(validated)
  const cleanPath = parsed.pathname.replace(/\/+$/g, '')
  const encodedRoom = encodeURIComponent(roomId)
  if (!cleanPath.includes(`/api/v1/companion/relay/${encodedRoom}`) && !cleanPath.includes(`/api/v1/companion/relay/${roomId}`)) {
    if (cleanPath.endsWith('/api/v1/companion/relay'))
      parsed.pathname = `${cleanPath}/${encodedRoom}`
    else if (!cleanPath || cleanPath === '/')
      parsed.pathname = `/api/v1/companion/relay/${encodedRoom}`
  }
  return parsed.toString()
}

export async function computeKeyFingerprint(publicKeyB64: string): Promise<string> {
  const input = new TextEncoder().encode(publicKeyB64.trim())
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input)
    const bytes = new Uint8Array(digest).slice(0, 8)
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase())
    return `${hex[0]}${hex[1]} · ${hex[2]}${hex[3]} · ${hex[4]}${hex[5]} · ${hex[6]}${hex[7]}`
  }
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
