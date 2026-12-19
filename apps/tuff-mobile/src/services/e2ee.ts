import type { E2EEFrame } from '@/protocol/types'
import { base64UrlToBytes, bytesToBase64Url } from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'

export type E2EECurve = 'X25519' | 'P-256'

export interface E2EEKeyPairExport {
  curve: E2EECurve
  publicKeyB64: string
  keyPair: CryptoKeyPair
}

const HKDF_INFO = new TextEncoder().encode('tuff-companion-v1')

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle)
    throw new CompanionProtocolError('WEBCRYPTO_UNAVAILABLE', 'Web Crypto subtle API is unavailable in this environment.')
  return subtle
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

/**
 * Generates an ephemeral keypair using X25519 when supported by the runtime,
 * falling back cleanly to ECDH P-256 for older WebViews.
 */
export async function generateE2EEKeyPair(preferredCurve?: E2EECurve): Promise<E2EEKeyPairExport> {
  const subtle = getSubtle()

  if (preferredCurve !== 'P-256') {
    try {
      const keyPair = await subtle.generateKey(
        { name: 'X25519' },
        true,
        ['deriveBits'],
      ) as CryptoKeyPair
      const rawPub = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey))
      return {
        curve: 'X25519',
        publicKeyB64: bytesToBase64Url(rawPub),
        keyPair,
      }
    }
    catch {
      if (preferredCurve === 'X25519')
        throw new CompanionProtocolError('X25519_UNSUPPORTED', 'X25519 is not supported by this WebCrypto implementation.')
    }
  }

  const keyPair = await subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )
  const rawPub = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey))
  return {
    curve: 'P-256',
    publicKeyB64: bytesToBase64Url(rawPub),
    keyPair,
  }
}

export function detectCurveFromPublicKey(publicKeyB64: string): E2EECurve {
  const raw = base64UrlToBytes(publicKeyB64)
  // Raw X25519 public key is 32 bytes; uncompressed P-256 point is 65 bytes (0x04 || x || y).
  if (raw.byteLength === 32)
    return 'X25519'
  if (raw.byteLength === 65 && raw[0] === 0x04)
    return 'P-256'
  throw new CompanionProtocolError('INVALID_PUBLIC_KEY', `Unrecognized public key length: ${raw.byteLength} bytes.`)
}

/**
 * Derives the shared AES-256-GCM session key via X25519 (or P-256 fallback) + HKDF-SHA256.
 */
export async function deriveSharedAesKey(
  localKeyPair: E2EEKeyPairExport,
  peerPublicKeyB64: string,
  roomId: string,
): Promise<CryptoKey> {
  const subtle = getSubtle()
  const peerRaw = base64UrlToBytes(peerPublicKeyB64)

  let sharedBits: ArrayBuffer
  if (localKeyPair.curve === 'X25519') {
    const peerKey = await subtle.importKey(
      'raw',
      toArrayBuffer(peerRaw),
      { name: 'X25519' },
      false,
      [],
    )
    sharedBits = await subtle.deriveBits(
      { name: 'X25519', public: peerKey },
      localKeyPair.keyPair.privateKey,
      256,
    )
  }
  else {
    const peerKey = await subtle.importKey(
      'raw',
      toArrayBuffer(peerRaw),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    )
    sharedBits = await subtle.deriveBits(
      { name: 'ECDH', public: peerKey },
      localKeyPair.keyPair.privateKey,
      256,
    )
  }

  const hkdfBase = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey'])
  const salt = new TextEncoder().encode(roomId)
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(HKDF_INFO),
    },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/**
 * Stateful E2EE framing session enforcing monotonic sequence numbers (anti-replay)
 * and authenticated AES-256-GCM encryption bound to sender & seq as AAD.
 */
export class CompanionE2EESession {
  private readonly key: CryptoKey
  private readonly role: 'host' | 'mobile'
  private sendSeq = 0
  private lastRecvSeq = 0

  constructor(key: CryptoKey, role: 'host' | 'mobile' = 'mobile') {
    this.key = key
    this.role = role
  }

  async encryptJson(payload: unknown): Promise<E2EEFrame> {
    const subtle = getSubtle()
    const seq = ++this.sendSeq
    const iv = new Uint8Array(12)
    globalThis.crypto.getRandomValues(iv)
    const plaintext = new TextEncoder().encode(JSON.stringify(payload))
    const aad = new TextEncoder().encode(`v1:${this.role}:${seq}`)

    const ciphertext = await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
      },
      this.key,
      toArrayBuffer(plaintext),
    )

    return {
      v: 1,
      iv: bytesToBase64Url(iv),
      ct: bytesToBase64Url(new Uint8Array(ciphertext)),
      seq,
      sender: this.role,
    }
  }

  async decryptJson<T = unknown>(frame: E2EEFrame): Promise<T> {
    if (frame.v !== 1)
      throw new CompanionProtocolError('UNSUPPORTED_FRAME_VERSION', `Unsupported E2EE frame version: ${String(frame.v)}`)

    if (frame.sender === this.role)
      throw new CompanionProtocolError('REFLECTED_FRAME', 'Refused reflected E2EE frame from own sender role.')

    if (!Number.isInteger(frame.seq) || frame.seq <= this.lastRecvSeq)
      throw new CompanionProtocolError('REPLAY_DETECTED', `Rejected replayed or out-of-order frame seq=${frame.seq} (last=${this.lastRecvSeq}).`)

    const subtle = getSubtle()
    const iv = base64UrlToBytes(frame.iv)
    const ct = base64UrlToBytes(frame.ct)
    const aad = new TextEncoder().encode(`v1:${frame.sender}:${frame.seq}`)

    try {
      const plaintext = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: toArrayBuffer(aad),
        },
        this.key,
        toArrayBuffer(ct),
      )
      this.lastRecvSeq = frame.seq
      const decoded = new TextDecoder().decode(plaintext)
      return JSON.parse(decoded) as T
    }
    catch (error) {
      if (error instanceof CompanionProtocolError)
        throw error
      throw new CompanionProtocolError('DECRYPT_FAILED', 'Failed to authenticate or decrypt E2EE frame.')
    }
  }
}

export function isE2EEFrame(value: unknown): value is E2EEFrame {
  if (!value || typeof value !== 'object')
    return false
  const frame = value as Record<string, unknown>
  return (
    frame.v === 1
    && typeof frame.iv === 'string'
    && typeof frame.ct === 'string'
    && typeof frame.seq === 'number'
    && (frame.sender === 'host' || frame.sender === 'mobile')
  )
}
