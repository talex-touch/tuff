import type { E2EEFrame } from '@/protocol/types'
import {
  CompanionReplayGuard,
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  isCompanionEncryptedFrame,
} from '@talex-touch/utils/remote-companion'
import { base64UrlToBytes, bytesToBase64Url } from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'

export type E2EECurve = 'X25519' | 'P-256'

export interface E2EEKeyPairExport {
  curve: E2EECurve
  publicKeyB64: string
  keyPair: CryptoKeyPair
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle)
    throw new CompanionProtocolError('WEBCRYPTO_UNAVAILABLE', 'Web Crypto subtle API is unavailable in this environment.')
  return subtle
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
 * Derives the shared AES-256-GCM session key via the canonical
 * `@talex-touch/utils/remote-companion` X25519/P-256 + HKDF-SHA256 derivation:
 * salt = SHA-256("tuff:remote-companion:v1:<roomId>:<pairingCode>"),
 * info = "remote-companion-frame-key".
 */
export async function deriveSharedAesKey(
  localKeyPair: E2EEKeyPairExport,
  peerPublicKeyB64: string,
  roomId: string,
  pairingCode = '',
): Promise<CryptoKey> {
  return deriveCompanionSessionKey(
    localKeyPair.keyPair.privateKey,
    peerPublicKeyB64,
    localKeyPair.curve,
    roomId,
    pairingCode,
  )
}

/**
 * Stateful E2EE framing session delegating directly to `@talex-touch/utils/remote-companion`
 * AES-256-GCM framing (AAD `{"v":1,"seq":...,"sender":...}`) with strict monotonic anti-replay
 * and reflection defense.
 */
export class CompanionE2EESession {
  private readonly key: CryptoKey
  private readonly role: 'host' | 'mobile'
  private readonly replayGuard = new CompanionReplayGuard()
  private sendSeq = 0

  constructor(key: CryptoKey, role: 'host' | 'mobile' = 'mobile') {
    this.key = key
    this.role = role
  }

  async encryptJson(payload: unknown): Promise<E2EEFrame> {
    const seq = ++this.sendSeq
    return encryptCompanionFrame(
      this.key,
      payload as Record<string, unknown>,
      seq,
      this.role,
    )
  }

  async decryptJson<T = unknown>(frame: E2EEFrame): Promise<T> {
    if (frame.v !== 1)
      throw new CompanionProtocolError('UNSUPPORTED_FRAME_VERSION', `Unsupported E2EE frame version: ${String(frame.v)}`)

    if (frame.sender === this.role)
      throw new CompanionProtocolError('REFLECTED_FRAME', 'Refused reflected E2EE frame from own sender role.')

    try {
      const plaintext = await decryptCompanionFrame(this.key, frame, this.replayGuard)
      return plaintext as T
    }
    catch (error) {
      if (error instanceof CompanionProtocolError)
        throw error
      const code = error instanceof Error ? error.message : String(error)
      if (code === 'COMPANION_REPLAY_REJECTED') {
        throw new CompanionProtocolError(
          'REPLAY_DETECTED',
          `Rejected replayed or out-of-order frame seq=${frame.seq} (last=${this.replayGuard.getLastSeen(frame.sender)}).`,
        )
      }
      throw new CompanionProtocolError('DECRYPT_FAILED', 'Failed to authenticate or decrypt E2EE frame.')
    }
  }
}

export function isE2EEFrame(value: unknown): value is E2EEFrame {
  return isCompanionEncryptedFrame(value)
}
