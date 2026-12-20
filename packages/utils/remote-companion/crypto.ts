import type { CompanionEncryptedFrame, CompanionSender } from './protocol'

export type CompanionCurve = 'X25519' | 'P-256'

export interface CompanionKeyPair {
  curve: CompanionCurve
  publicKeyB64: string
  privateKey: CryptoKey
}

function getCrypto(): Crypto {
  const value = globalThis.crypto
  if (!value?.subtle) throw new Error('COMPANION_WEB_CRYPTO_UNAVAILABLE')
  return value
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (const byte of input) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function textBytes(value: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(value)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function curveAlgorithm(curve: CompanionCurve): Algorithm {
  return curve === 'X25519'
    ? ({ name: 'X25519' } as unknown as Algorithm)
    : ({ name: 'ECDH', namedCurve: 'P-256' } as unknown as Algorithm)
}

function deriveAlgorithm(curve: CompanionCurve, publicKey: CryptoKey): Algorithm {
  return curve === 'X25519'
    ? ({ name: 'X25519', public: publicKey } as unknown as Algorithm)
    : ({ name: 'ECDH', public: publicKey } as unknown as Algorithm)
}

export async function generateCompanionKeyPair(): Promise<CompanionKeyPair> {
  const subtle = getCrypto().subtle
  try {
    const generated = (await subtle.generateKey(
      curveAlgorithm('X25519'),
      true,
      ['deriveBits']
    )) as CryptoKeyPair
    const publicKey = await subtle.exportKey('raw', generated.publicKey)
    return { curve: 'X25519', publicKeyB64: toBase64Url(publicKey), privateKey: generated.privateKey }
  } catch {
    const generated = (await subtle.generateKey(
      curveAlgorithm('P-256'),
      true,
      ['deriveBits']
    )) as CryptoKeyPair
    const publicKey = await subtle.exportKey('raw', generated.publicKey)
    return { curve: 'P-256', publicKeyB64: toBase64Url(publicKey), privateKey: generated.privateKey }
  }
}

export async function importCompanionPublicKey(
  curve: CompanionCurve,
  publicKeyB64: string
): Promise<CryptoKey> {
  const subtle = getCrypto().subtle
  const bytes = fromBase64Url(publicKeyB64)
  return await subtle.importKey('raw', bytes, curveAlgorithm(curve), true, [])
}

export async function exportCompanionPrivateKey(keyPair: CompanionKeyPair): Promise<string> {
  const jwk = await getCrypto().subtle.exportKey('jwk', keyPair.privateKey)
  return JSON.stringify({ v: 1, curve: keyPair.curve, publicKeyB64: keyPair.publicKeyB64, privateKey: jwk })
}

export async function importCompanionPrivateKey(envelope: string): Promise<CompanionKeyPair> {
  const parsed = JSON.parse(envelope) as {
    v?: unknown
    curve?: unknown
    publicKeyB64?: unknown
    privateKey?: JsonWebKey
  }
  if (parsed.v !== 1 || (parsed.curve !== 'X25519' && parsed.curve !== 'P-256') || typeof parsed.publicKeyB64 !== 'string' || !parsed.privateKey) {
    throw new Error('COMPANION_INVALID_KEY_ENVELOPE')
  }
  const privateKey = await getCrypto().subtle.importKey('jwk', parsed.privateKey, curveAlgorithm(parsed.curve), true, ['deriveBits'])
  return { curve: parsed.curve, publicKeyB64: parsed.publicKeyB64, privateKey }
}

export async function deriveCompanionSessionKey(
  localPrivateKey: CryptoKey,
  remotePublicKeyB64: string,
  curve: CompanionCurve,
  roomId: string,
  pairingCode: string
): Promise<CryptoKey> {
  const subtle = getCrypto().subtle
  const remotePublicKey = await importCompanionPublicKey(curve, remotePublicKeyB64)
  const sharedBits = await subtle.deriveBits(deriveAlgorithm(curve, remotePublicKey), localPrivateKey, 256)
  const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey'])
  const salt = await subtle.digest('SHA-256', textBytes(`tuff:remote-companion:v1:${roomId}:${pairingCode}`))
  return await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: textBytes('remote-companion-frame-key') },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export interface EncryptedFramePayload {
  frame: CompanionEncryptedFrame
  plaintext: Record<string, unknown>
}

export async function encryptCompanionFrame(
  key: CryptoKey,
  payload: Record<string, unknown>,
  seq: number,
  sender: CompanionSender
): Promise<CompanionEncryptedFrame> {
  if (!Number.isSafeInteger(seq) || seq <= 0) throw new Error('COMPANION_INVALID_SEQUENCE')
  const subtle = getCrypto().subtle
  const iv = crypto.getRandomValues(new Uint8Array(12)).buffer.slice(0) as ArrayBuffer
  const aad = textBytes(JSON.stringify({ v: 1, seq, sender }))
  const plaintext = textBytes(JSON.stringify(payload))
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext)
  return { v: 1, iv: toBase64Url(iv), ct: toBase64Url(ciphertext), seq, sender }
}

export async function decryptCompanionFrame(
  key: CryptoKey,
  frame: CompanionEncryptedFrame,
  replayGuard?: CompanionReplayGuard
): Promise<Record<string, unknown>> {
  if (frame.v !== 1 || !Number.isSafeInteger(frame.seq) || frame.seq <= 0) {
    throw new Error('COMPANION_INVALID_FRAME')
  }
  replayGuard?.check(frame.sender, frame.seq)
  const subtle = getCrypto().subtle
  const iv = fromBase64Url(frame.iv)
  const aad = textBytes(JSON.stringify({ v: 1, seq: frame.seq, sender: frame.sender }))
  let parsed: unknown
  try {
    const plaintext = await subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      key,
      fromBase64Url(frame.ct)
    )
    parsed = JSON.parse(new TextDecoder().decode(plaintext)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid payload')
  } catch {
    throw new Error('COMPANION_FRAME_AUTH_FAILED')
  }
  // Transactional replay commit: only advance high-water mark AFTER AEAD authentication succeeds.
  replayGuard?.check(frame.sender, frame.seq)
  replayGuard?.commit(frame.sender, frame.seq)
  return parsed as Record<string, unknown>
}

export class CompanionReplayGuard {
  private readonly lastSeen = new Map<CompanionSender, number>()

  check(sender: CompanionSender, seq: number): void {
    const previous = this.lastSeen.get(sender) ?? 0
    if (!Number.isSafeInteger(seq) || seq <= previous) throw new Error('COMPANION_REPLAY_REJECTED')
  }

  commit(sender: CompanionSender, seq: number): void {
    const previous = this.lastSeen.get(sender) ?? 0
    if (seq > previous) this.lastSeen.set(sender, seq)
  }

  getLastSeen(sender: CompanionSender): number {
    return this.lastSeen.get(sender) ?? 0
  }
}

export function formatKeyFingerprint(publicKeyB64: string): string {
  const bytes = new Uint8Array(fromBase64Url(publicKeyB64))
  let hex = ''
  for (const byte of bytes.slice(0, 8)) hex += byte.toString(16).padStart(2, '0')
  return hex.toUpperCase().padEnd(16, '0').match(/.{4}/g)!.join('-')
}
