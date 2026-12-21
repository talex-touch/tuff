import { gcm } from '@noble/ciphers/aes.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { p256 } from '@noble/curves/nist.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

type BufferInput = ArrayBuffer | ArrayBufferView

function toBytes(input: BufferInput): Uint8Array {
  if (input instanceof Uint8Array)
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  if (ArrayBuffer.isView(input))
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  return new Uint8Array(input)
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

interface InternalCryptoKey {
  readonly type: 'public' | 'private' | 'secret'
  readonly extractable: boolean
  readonly algorithm: KeyAlgorithm
  readonly usages: KeyUsage[]
  readonly __raw: Uint8Array
  readonly __kind: 'X25519' | 'P-256' | 'HKDF' | 'AES-GCM'
}

function isInternalKey(key: unknown): key is InternalCryptoKey {
  return Boolean(key && typeof key === 'object' && '__raw' in key && '__kind' in key)
}

function resolveAlgName(algorithm: AlgorithmIdentifier | KeyAlgorithm): string {
  return typeof algorithm === 'string' ? algorithm : algorithm.name
}

function resolveRandomBytes(byteLength: number): Uint8Array {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const out = new Uint8Array(byteLength)
    globalThis.crypto.getRandomValues(out)
    return out
  }
  try {
    // React Native / Expo native CSPRNG
    const expoCrypto = require('expo-crypto') as { getRandomBytes: (len: number) => Uint8Array }
    return new Uint8Array(expoCrypto.getRandomBytes(byteLength))
  }
  catch {
    throw new Error('CSPRNG unavailable: neither crypto.getRandomValues nor expo-crypto.getRandomBytes is present.')
  }
}

/**
 * Spec-compatible Web Crypto `SubtleCrypto` implementation covering the exact
 * cryptographic primitives used by `@talex-touch/utils/remote-companion`:
 * - X25519 & ECDH P-256 keygen / raw import & export / deriveBits(256)
 * - SHA-256 digest
 * - HKDF-SHA256 -> AES-256-GCM key derivation
 * - AES-256-GCM authenticated encryption / decryption with AAD
 */
export function createNobleSubtleCrypto(): SubtleCrypto {
  const subtle = {
    async generateKey(
      algorithm: AlgorithmIdentifier,
      extractable: boolean,
      keyUsages: readonly KeyUsage[],
    ): Promise<CryptoKeyPair> {
      const name = resolveAlgName(algorithm)
      if (name === 'X25519') {
        const priv = resolveRandomBytes(32)
        const pub = x25519.getPublicKey(priv)
        return {
          privateKey: {
            type: 'private',
            extractable,
            algorithm: { name: 'X25519' },
            usages: [...keyUsages],
            __raw: priv,
            __kind: 'X25519',
          } as unknown as CryptoKey,
          publicKey: {
            type: 'public',
            extractable: true,
            algorithm: { name: 'X25519' },
            usages: [],
            __raw: pub,
            __kind: 'X25519',
          } as unknown as CryptoKey,
        }
      }

      if (name === 'ECDH') {
        const namedCurve = typeof algorithm === 'object' && 'namedCurve' in algorithm
          ? String((algorithm as { namedCurve?: unknown }).namedCurve)
          : ''
        if (namedCurve !== 'P-256')
          throw new Error(`Unsupported ECDH curve: ${namedCurve}`)
        const priv = p256.utils.randomSecretKey()
        const pub = p256.getPublicKey(priv, false)
        return {
          privateKey: {
            type: 'private',
            extractable,
            algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
            usages: [...keyUsages],
            __raw: priv,
            __kind: 'P-256',
          } as unknown as CryptoKey,
          publicKey: {
            type: 'public',
            extractable: true,
            algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
            usages: [],
            __raw: pub,
            __kind: 'P-256',
          } as unknown as CryptoKey,
        }
      }

      throw new Error(`Unsupported generateKey algorithm: ${name}`)
    },

    async exportKey(format: KeyFormat, key: CryptoKey): Promise<ArrayBuffer> {
      if (format !== 'raw')
        throw new Error(`Unsupported exportKey format: ${format}`)
      if (!isInternalKey(key))
        throw new Error('Foreign CryptoKey passed to Noble SubtleCrypto.')
      return toArrayBuffer(key.__raw)
    },

    async importKey(
      format: KeyFormat,
      keyData: BufferInput,
      algorithm: AlgorithmIdentifier,
      extractable: boolean,
      keyUsages: readonly KeyUsage[],
    ): Promise<CryptoKey> {
      if (format !== 'raw')
        throw new Error(`Unsupported importKey format: ${format}`)
      const bytes = new Uint8Array(toBytes(keyData))
      const name = resolveAlgName(algorithm)

      if (name === 'X25519') {
        return {
          type: 'public',
          extractable,
          algorithm: { name: 'X25519' },
          usages: [...keyUsages],
          __raw: bytes,
          __kind: 'X25519',
        } as unknown as CryptoKey
      }

      if (name === 'ECDH') {
        return {
          type: 'public',
          extractable,
          algorithm: { name: 'ECDH', namedCurve: 'P-256' } as KeyAlgorithm,
          usages: [...keyUsages],
          __raw: bytes,
          __kind: 'P-256',
        } as unknown as CryptoKey
      }

      if (name === 'HKDF') {
        return {
          type: 'secret',
          extractable,
          algorithm: { name: 'HKDF' },
          usages: [...keyUsages],
          __raw: bytes,
          __kind: 'HKDF',
        } as unknown as CryptoKey
      }

      if (name === 'AES-GCM') {
        return {
          type: 'secret',
          extractable,
          algorithm: { name: 'AES-GCM', length: bytes.byteLength * 8 } as KeyAlgorithm,
          usages: [...keyUsages],
          __raw: bytes,
          __kind: 'AES-GCM',
        } as unknown as CryptoKey
      }

      throw new Error(`Unsupported importKey algorithm: ${name}`)
    },

    async deriveBits(
      algorithm: AlgorithmIdentifier & { public?: CryptoKey },
      baseKey: CryptoKey,
      length: number,
    ): Promise<ArrayBuffer> {
      if (!isInternalKey(baseKey) || !isInternalKey(algorithm.public))
        throw new Error('Invalid keys passed to deriveBits.')
      const name = resolveAlgName(algorithm)
      if (name === 'X25519') {
        const shared = x25519.getSharedSecret(baseKey.__raw, algorithm.public.__raw)
        return toArrayBuffer(shared.slice(0, length / 8))
      }
      if (name === 'ECDH') {
        // Uncompressed shared point is 65 bytes (0x04 || x(32) || y(32)); WebCrypto ECDH returns x.
        const sharedPoint = p256.getSharedSecret(baseKey.__raw, algorithm.public.__raw, false)
        const xCoord = sharedPoint.slice(1, 33)
        return toArrayBuffer(xCoord.slice(0, length / 8))
      }
      throw new Error(`Unsupported deriveBits algorithm: ${name}`)
    },

    async digest(algorithm: AlgorithmIdentifier, data: BufferInput): Promise<ArrayBuffer> {
      const name = resolveAlgName(algorithm)
      if (name !== 'SHA-256')
        throw new Error(`Unsupported digest algorithm: ${name}`)
      return toArrayBuffer(sha256(toBytes(data)))
    },

    async deriveKey(
      algorithm: HkdfParams,
      baseKey: CryptoKey,
      derivedKeyType: AesDerivedKeyParams,
      extractable: boolean,
      keyUsages: readonly KeyUsage[],
    ): Promise<CryptoKey> {
      if (!isInternalKey(baseKey) || baseKey.__kind !== 'HKDF')
        throw new Error('deriveKey expects an HKDF base key.')
      if (resolveAlgName(algorithm.hash) !== 'SHA-256')
        throw new Error(`Unsupported HKDF hash: ${resolveAlgName(algorithm.hash)}`)
      const byteLen = Math.floor((derivedKeyType.length ?? 256) / 8)
      const derived = hkdf(
        sha256,
        baseKey.__raw,
        toBytes(algorithm.salt as BufferInput),
        toBytes(algorithm.info as BufferInput),
        byteLen,
      )
      return {
        type: 'secret',
        extractable,
        algorithm: { name: 'AES-GCM', length: derived.byteLength * 8 } as KeyAlgorithm,
        usages: [...keyUsages],
        __raw: derived,
        __kind: 'AES-GCM',
      } as unknown as CryptoKey
    },

    async encrypt(
      algorithm: AesGcmParams,
      key: CryptoKey,
      data: BufferInput,
    ): Promise<ArrayBuffer> {
      if (!isInternalKey(key) || key.__kind !== 'AES-GCM')
        throw new Error('encrypt expects an AES-GCM key.')
      const iv = toBytes(algorithm.iv as BufferInput)
      const aad = algorithm.additionalData ? toBytes(algorithm.additionalData as BufferInput) : undefined
      const cipher = gcm(key.__raw, iv, aad)
      return toArrayBuffer(cipher.encrypt(toBytes(data)))
    },

    async decrypt(
      algorithm: AesGcmParams,
      key: CryptoKey,
      data: BufferInput,
    ): Promise<ArrayBuffer> {
      if (!isInternalKey(key) || key.__kind !== 'AES-GCM')
        throw new Error('decrypt expects an AES-GCM key.')
      const iv = toBytes(algorithm.iv as BufferInput)
      const aad = algorithm.additionalData ? toBytes(algorithm.additionalData as BufferInput) : undefined
      const cipher = gcm(key.__raw, iv, aad)
      return toArrayBuffer(cipher.decrypt(toBytes(data)))
    },
  }

  return subtle as unknown as SubtleCrypto
}

/**
 * Installs `globalThis.crypto.getRandomValues` and `globalThis.crypto.subtle`
 * on React Native / Hermes where native Web Crypto is absent.
 * No-op in Node.js and modern browsers that already expose `crypto.subtle`.
 */
export function ensureWebCryptoPolyfill(): void {
  const g = globalThis as unknown as {
    crypto?: {
      getRandomValues?: <T extends ArrayBufferView>(arr: T) => T
      subtle?: SubtleCrypto
    }
  }

  if (!g.crypto)
    g.crypto = {}

  if (typeof g.crypto.getRandomValues !== 'function') {
    g.crypto.getRandomValues = <T extends ArrayBufferView>(arr: T): T => {
      const random = resolveRandomBytes(arr.byteLength)
      new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength).set(random)
      return arr
    }
  }

  if (!g.crypto.subtle) {
    g.crypto.subtle = createNobleSubtleCrypto()
  }
}
