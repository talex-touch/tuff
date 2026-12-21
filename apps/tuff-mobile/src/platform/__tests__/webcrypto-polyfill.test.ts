import { describe, expect, it } from 'vitest'
import { bytesToBase64Url } from '@/protocol/pairing'
import { createNobleSubtleCrypto } from '../webcrypto-polyfill'

describe('Hermes Noble SubtleCrypto E2EE interoperability', () => {
  it('interoperates bit-for-bit with native Node WebCrypto for X25519 + HKDF-SHA256 + AES-256-GCM', async () => {
    const nativeSubtle = globalThis.crypto.subtle
    const nobleSubtle = createNobleSubtleCrypto()

    // Desktop host uses native WebCrypto; Mobile uses Noble Hermes SubtleCrypto
    const hostPair = await nativeSubtle.generateKey({ name: 'X25519' }, true, ['deriveBits']) as CryptoKeyPair
    const mobilePair = await nobleSubtle.generateKey({ name: 'X25519' }, true, ['deriveBits']) as CryptoKeyPair

    const hostPubRaw = new Uint8Array(await nativeSubtle.exportKey('raw', hostPair.publicKey))
    const mobilePubRaw = new Uint8Array(await nobleSubtle.exportKey('raw', mobilePair.publicKey))
    expect(hostPubRaw.byteLength).toBe(32)
    expect(mobilePubRaw.byteLength).toBe(32)

    const hostImportedMobile = await nativeSubtle.importKey('raw', mobilePubRaw, { name: 'X25519' }, true, [])
    const mobileImportedHost = await nobleSubtle.importKey('raw', hostPubRaw, { name: 'X25519' }, true, [])

    const hostBits = new Uint8Array(
      await nativeSubtle.deriveBits({ name: 'X25519', public: hostImportedMobile } as Algorithm, hostPair.privateKey, 256),
    )
    const mobileBits = new Uint8Array(
      await nobleSubtle.deriveBits({ name: 'X25519', public: mobileImportedHost } as Algorithm, mobilePair.privateKey, 256),
    )
    expect(bytesToBase64Url(mobileBits)).toBe(bytesToBase64Url(hostBits))

    // Derive identical HKDF-SHA256 -> AES-256-GCM session keys
    const saltInput = new TextEncoder().encode('tuff:remote-companion:v1:room-rn:123456')
    const info = new TextEncoder().encode('remote-companion-frame-key')

    const hostSalt = await nativeSubtle.digest('SHA-256', saltInput)
    const mobileSalt = await nobleSubtle.digest('SHA-256', saltInput)
    expect(bytesToBase64Url(new Uint8Array(mobileSalt))).toBe(bytesToBase64Url(new Uint8Array(hostSalt)))

    const hostHkdf = await nativeSubtle.importKey('raw', hostBits, 'HKDF', false, ['deriveKey'])
    const mobileHkdf = await nobleSubtle.importKey('raw', mobileBits, 'HKDF', false, ['deriveKey'])

    const hostAes = await nativeSubtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: hostSalt, info },
      hostHkdf,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
    const mobileAes = await nobleSubtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: mobileSalt, info },
      mobileHkdf,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )

    // Encrypt on Mobile (Noble), decrypt on Desktop (native WebCrypto), and vice-versa
    const iv1 = globalThis.crypto.getRandomValues(new Uint8Array(12))
    const aad = new TextEncoder().encode(JSON.stringify({ v: 1, seq: 1, sender: 'mobile' }))
    const msg = new TextEncoder().encode(JSON.stringify({ kind: 'rpc_request', method: 'sessions.list' }))

    const ctFromMobile = await nobleSubtle.encrypt({ name: 'AES-GCM', iv: iv1, additionalData: aad }, mobileAes, msg)
    const ptOnHost = await nativeSubtle.decrypt({ name: 'AES-GCM', iv: iv1, additionalData: aad }, hostAes, ctFromMobile)
    expect(new TextDecoder().decode(ptOnHost)).toBe(new TextDecoder().decode(msg))

    const iv2 = globalThis.crypto.getRandomValues(new Uint8Array(12))
    const ctFromHost = await nativeSubtle.encrypt({ name: 'AES-GCM', iv: iv2, additionalData: aad }, hostAes, msg)
    const ptOnMobile = await nobleSubtle.decrypt({ name: 'AES-GCM', iv: iv2, additionalData: aad }, mobileAes, ctFromHost)
    expect(new TextDecoder().decode(ptOnMobile)).toBe(new TextDecoder().decode(msg))
  })

  it('interoperates bit-for-bit with native Node WebCrypto for ECDH P-256 fallback', async () => {
    const nativeSubtle = globalThis.crypto.subtle
    const nobleSubtle = createNobleSubtleCrypto()

    const hostPair = await nativeSubtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    const mobilePair = await nobleSubtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])

    const hostPubRaw = new Uint8Array(await nativeSubtle.exportKey('raw', hostPair.publicKey))
    const mobilePubRaw = new Uint8Array(await nobleSubtle.exportKey('raw', mobilePair.publicKey))
    expect(mobilePubRaw.byteLength).toBe(65)
    expect(mobilePubRaw[0]).toBe(0x04)

    const hostImported = await nativeSubtle.importKey('raw', mobilePubRaw, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
    const mobileImported = await nobleSubtle.importKey('raw', hostPubRaw, { name: 'ECDH', namedCurve: 'P-256' }, true, [])

    const hostBits = new Uint8Array(
      await nativeSubtle.deriveBits({ name: 'ECDH', public: hostImported }, hostPair.privateKey, 256),
    )
    const mobileBits = new Uint8Array(
      await nobleSubtle.deriveBits({ name: 'ECDH', public: mobileImported }, mobilePair.privateKey, 256),
    )
    expect(bytesToBase64Url(mobileBits)).toBe(bytesToBase64Url(hostBits))
  })
})
