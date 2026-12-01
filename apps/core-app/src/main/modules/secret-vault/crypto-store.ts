import { Buffer } from 'node:buffer'
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual
} from 'node:crypto'
import { promisify } from 'node:util'
import {
  getSecureStoreValueStrict,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import {
  SecretVaultError,
  SecretVaultErrorCode,
  systemVaultClock,
  VAULT_DEFAULT_EPHEMERAL_TTL_MS,
  VAULT_DEFAULT_KEK_IDLE_TTL_MS,
  VAULT_MASTER_VERIFIER_KEY,
  VAULT_MASTER_VERIFIER_PURPOSE,
  VAULT_MAX_EPHEMERAL_TTL_MS,
  VAULT_SECURE_STORE_PREFIX,
  VAULT_SECURE_STORE_PURPOSE,
  type SecretVaultClock,
  type SecretVaultSensitivity
} from './types'

const scryptAsync = promisify(scrypt) as (
  password: Buffer,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>

/** Constant-time UTF-8 string comparison for bridge tokens and prompt nonces. */
export function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Scrypt parameters pinned by `secret-vault-contracts.md` §3.2. */
export const VAULT_SCRYPT_N = 32768
export const VAULT_SCRYPT_R = 8
export const VAULT_SCRYPT_P = 1
export const VAULT_SCRYPT_MAXMEM = 64 * 1024 * 1024
const KEK_BYTES = 32
const SALT_BYTES = 16
const GCM_IV_BYTES = 12
const GCM_TAG_BYTES = 16
const MIN_MASTER_PASSPHRASE_LENGTH = 8
const MAX_MASTER_PASSPHRASE_BYTES = 1024
const MASTER_VERIFIER_MAGIC = 'tuff-secret-vault-master-v1'

interface MasterVerifierEnvelope {
  v: 1
  kdf: {
    name: 'scrypt'
    N: number
    r: number
    p: number
    salt: string
  }
  alg: 'A256GCM'
  iv: string
  tag: string
  c: string
}

interface LockedEntryInnerEnvelope {
  v: 1
  tier: 'locked'
  kdf: {
    name: 'scrypt'
    N: number
    r: number
    p: number
  }
  alg: 'A256GCM'
  entrySalt: string
  iv: string
  tag: string
  c: string
}

interface EphemeralSecretEntry {
  buf: Buffer
  expiresAt: number
  singleUse: boolean
}

export interface VaultSecureStoreAdapter {
  isAvailable: (rootPath: string) => boolean
  getValueStrict: (rootPath: string, key: string, purpose: string) => Promise<string | null>
  setValue: (
    rootPath: string,
    key: string,
    value: string | null,
    purpose: string
  ) => Promise<boolean>
}

const defaultSecureStoreAdapter: VaultSecureStoreAdapter = {
  isAvailable: (rootPath) => isSecureStoreAvailable(rootPath),
  getValueStrict: (rootPath, key, purpose) => getSecureStoreValueStrict(rootPath, key, purpose),
  setValue: (rootPath, key, value, purpose) => setSecureStoreValue(rootPath, key, value, purpose)
}

export interface SecretVaultCryptoStoreOptions {
  resolveRootPath: () => string
  clock?: SecretVaultClock
  kekIdleTtlMs?: number
  secureStore?: VaultSecureStoreAdapter
}

export function buildVaultSecureStoreKey(entryId: string): string {
  return `${VAULT_SECURE_STORE_PREFIX}${entryId}`
}

function validateMasterPassphrase(passphrase: string): Buffer {
  if (typeof passphrase !== 'string') {
    throw new SecretVaultError(
      SecretVaultErrorCode.PassphraseInvalid,
      'Master passphrase must be a string'
    )
  }
  const codePoints = Array.from(passphrase).length
  const byteLen = Buffer.byteLength(passphrase, 'utf8')
  if (codePoints < MIN_MASTER_PASSPHRASE_LENGTH || byteLen > MAX_MASTER_PASSPHRASE_BYTES) {
    throw new SecretVaultError(
      SecretVaultErrorCode.PassphraseInvalid,
      'Master passphrase must be at least 8 characters'
    )
  }
  return Buffer.from(passphrase, 'utf8')
}

async function deriveMasterKek(passphrase: string, salt: Buffer): Promise<Buffer> {
  const passBuf = validateMasterPassphrase(passphrase)
  try {
    return await scryptAsync(passBuf, salt, KEK_BYTES, {
      N: VAULT_SCRYPT_N,
      r: VAULT_SCRYPT_R,
      p: VAULT_SCRYPT_P,
      maxmem: VAULT_SCRYPT_MAXMEM
    })
  } finally {
    passBuf.fill(0)
  }
}

function deriveEntryKeyFromKek(kek: Buffer, entryId: string, entrySalt: Buffer): Buffer {
  const info = Buffer.from(`secret-vault-locked:v1:${entryId}`, 'utf8')
  return Buffer.from(hkdfSync('sha256', kek, entrySalt, info, KEK_BYTES))
}

function encryptAesGcm(
  key: Buffer,
  plaintext: Buffer,
  aad: string
): {
  iv: string
  tag: string
  c: string
} {
  const iv = randomBytes(GCM_IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES })
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    c: ciphertext.toString('base64')
  }
}

function decryptAesGcm(
  key: Buffer,
  payload: { iv: string; tag: string; c: string },
  aad: string
): Buffer {
  const iv = Buffer.from(payload.iv, 'base64')
  const tag = Buffer.from(payload.tag, 'base64')
  const ciphertext = Buffer.from(payload.c, 'base64')
  if (iv.byteLength !== GCM_IV_BYTES || tag.byteLength !== GCM_TAG_BYTES) {
    throw new Error('INVALID_AES_GCM_ENVELOPE')
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_BYTES })
    decipher.setAAD(Buffer.from(aad, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } finally {
    iv.fill(0)
    tag.fill(0)
    ciphertext.fill(0)
  }
}

function parseMasterVerifier(raw: string): MasterVerifierEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<MasterVerifierEnvelope>
    if (
      parsed?.v === 1 &&
      parsed.alg === 'A256GCM' &&
      parsed.kdf?.name === 'scrypt' &&
      parsed.kdf.N === VAULT_SCRYPT_N &&
      parsed.kdf.r === VAULT_SCRYPT_R &&
      parsed.kdf.p === VAULT_SCRYPT_P &&
      typeof parsed.kdf.salt === 'string' &&
      typeof parsed.iv === 'string' &&
      typeof parsed.tag === 'string' &&
      typeof parsed.c === 'string'
    ) {
      return parsed as MasterVerifierEnvelope
    }
  } catch {
    // Malformed envelope treated as null.
  }
  return null
}

function parseLockedInnerEnvelope(raw: string): LockedEntryInnerEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LockedEntryInnerEnvelope>
    if (
      parsed?.v === 1 &&
      parsed.tier === 'locked' &&
      parsed.alg === 'A256GCM' &&
      parsed.kdf?.name === 'scrypt' &&
      typeof parsed.entrySalt === 'string' &&
      typeof parsed.iv === 'string' &&
      typeof parsed.tag === 'string' &&
      typeof parsed.c === 'string'
    ) {
      return parsed as LockedEntryInnerEnvelope
    }
  } catch {
    // Malformed envelope treated as null.
  }
  return null
}

/**
 * 3-tier Secret Vault cryptographic store:
 * - `ephemeral`: in-memory `Buffer` only, zeroed on consume, TTL expiry, or Kill-Switch.
 * - `standard`: CoreApp `secure-store` (`local-secret` AES-256-GCM, prefix `vault.`, purpose `secret-vault-entry`).
 * - `locked`: inner `scrypt` (N=32768/r=8/p=1) KEK + AES-256-GCM + outer `secure-store`.
 *
 * Strictly zero OS Keychain / Credential Locker / libsecret / Electron `safeStorage`.
 */
export class SecretVaultCryptoStore {
  private readonly resolveRootPath: () => string
  private readonly clock: SecretVaultClock
  private readonly kekIdleTtlMs: number
  private readonly secureStore: VaultSecureStoreAdapter
  private readonly ephemeral = new Map<string, EphemeralSecretEntry>()
  private masterKek: Buffer | null = null
  private kekExpiresAt = 0

  constructor(options: SecretVaultCryptoStoreOptions) {
    this.resolveRootPath = options.resolveRootPath
    this.clock = options.clock ?? systemVaultClock
    this.kekIdleTtlMs = options.kekIdleTtlMs ?? VAULT_DEFAULT_KEK_IDLE_TTL_MS
    this.secureStore = options.secureStore ?? defaultSecureStoreAdapter
  }

  private getRootPath(): string {
    const rootPath = this.resolveRootPath()
    if (!rootPath || !this.secureStore.isAvailable(rootPath)) {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Local encrypted secure store is unavailable'
      )
    }
    return rootPath
  }

  private checkKekExpiry(): void {
    if (!this.masterKek) return
    if (this.clock.now() >= this.kekExpiresAt) {
      this.lockMaster()
    }
  }

  isMasterUnlocked(): boolean {
    this.checkKekExpiry()
    return this.masterKek !== null
  }

  async isMasterPassphraseConfigured(): Promise<boolean> {
    try {
      const rootPath = this.getRootPath()
      const raw = await this.secureStore.getValueStrict(
        rootPath,
        VAULT_MASTER_VERIFIER_KEY,
        VAULT_MASTER_VERIFIER_PURPOSE
      )
      return Boolean(raw && parseMasterVerifier(raw))
    } catch {
      return false
    }
  }

  /**
   * Unlocks the `locked` tier in memory using the user's master passphrase.
   * On first use (no verifier stored yet), creates and persists the encrypted
   * verifier under `vault.master.verifier` without ever writing the passphrase.
   */
  async unlockMaster(passphrase: string): Promise<void> {
    const rootPath = this.getRootPath()
    const existingRaw = await this.secureStore.getValueStrict(
      rootPath,
      VAULT_MASTER_VERIFIER_KEY,
      VAULT_MASTER_VERIFIER_PURPOSE
    )

    if (!existingRaw) {
      const salt = randomBytes(SALT_BYTES)
      const kek = await deriveMasterKek(passphrase, salt)
      const verifierPlain = Buffer.from(JSON.stringify({ check: MASTER_VERIFIER_MAGIC }), 'utf8')
      try {
        const encrypted = encryptAesGcm(kek, verifierPlain, VAULT_MASTER_VERIFIER_KEY)
        const envelope: MasterVerifierEnvelope = {
          v: 1,
          kdf: {
            name: 'scrypt',
            N: VAULT_SCRYPT_N,
            r: VAULT_SCRYPT_R,
            p: VAULT_SCRYPT_P,
            salt: salt.toString('base64')
          },
          alg: 'A256GCM',
          ...encrypted
        }
        const saved = await this.secureStore.setValue(
          rootPath,
          VAULT_MASTER_VERIFIER_KEY,
          JSON.stringify(envelope),
          VAULT_MASTER_VERIFIER_PURPOSE
        )
        if (!saved) {
          kek.fill(0)
          throw new SecretVaultError(
            SecretVaultErrorCode.StorageError,
            'Failed to initialize master vault verifier'
          )
        }
        this.lockMaster()
        this.masterKek = kek
        this.kekExpiresAt = this.clock.now() + this.kekIdleTtlMs
      } finally {
        verifierPlain.fill(0)
      }
      return
    }

    const verifier = parseMasterVerifier(existingRaw)
    if (!verifier) {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Master vault verifier envelope is corrupted'
      )
    }

    const salt = Buffer.from(verifier.kdf.salt, 'base64')
    if (salt.byteLength !== SALT_BYTES) {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Master vault verifier salt is invalid'
      )
    }

    const kek = await deriveMasterKek(passphrase, salt)
    let opened: Buffer | undefined
    try {
      opened = decryptAesGcm(kek, verifier, VAULT_MASTER_VERIFIER_KEY)
      const parsed = JSON.parse(opened.toString('utf8')) as { check?: unknown }
      if (parsed.check !== MASTER_VERIFIER_MAGIC) {
        throw new Error('VERIFIER_MISMATCH')
      }
    } catch {
      kek.fill(0)
      throw new SecretVaultError(
        SecretVaultErrorCode.PassphraseInvalid,
        'Incorrect master passphrase'
      )
    } finally {
      opened?.fill(0)
    }

    this.lockMaster()
    this.masterKek = kek
    this.kekExpiresAt = this.clock.now() + this.kekIdleTtlMs
  }

  /** Immediately zeroes the in-memory KEK buffer. */
  lockMaster(): void {
    if (this.masterKek) {
      this.masterKek.fill(0)
      this.masterKek = null
    }
    this.kekExpiresAt = 0
  }

  private requireMasterKek(): Buffer {
    this.checkKekExpiry()
    if (!this.masterKek) {
      throw new SecretVaultError(
        SecretVaultErrorCode.MasterLocked,
        'Master vault is locked; unlock with your master passphrase first'
      )
    }
    // Slide idle window on active authorized use.
    this.kekExpiresAt = this.clock.now() + this.kekIdleTtlMs
    return this.masterKek
  }

  private encodePayloadForTier(
    entryId: string,
    sensitivity: SecretVaultSensitivity,
    plaintext: string
  ): string {
    if (sensitivity === 'standard') {
      return plaintext
    }

    const kek = this.requireMasterKek()
    const entrySalt = randomBytes(SALT_BYTES)
    const entryKey = deriveEntryKeyFromKek(kek, entryId, entrySalt)
    const plainBuf = Buffer.from(plaintext, 'utf8')
    try {
      const encrypted = encryptAesGcm(entryKey, plainBuf, `vault:${entryId}`)
      const inner: LockedEntryInnerEnvelope = {
        v: 1,
        tier: 'locked',
        kdf: {
          name: 'scrypt',
          N: VAULT_SCRYPT_N,
          r: VAULT_SCRYPT_R,
          p: VAULT_SCRYPT_P
        },
        alg: 'A256GCM',
        entrySalt: entrySalt.toString('base64'),
        ...encrypted
      }
      return JSON.stringify(inner)
    } finally {
      entryKey.fill(0)
      plainBuf.fill(0)
    }
  }

  /**
   * Atomic write + rollback: writes ciphertext to `secure-store` FIRST, then commits
   * SQLite metadata via `persistMetadata`. If metadata persistence fails, rolls back
   * the `secure-store` entry to its prior state (or deletes it for new entries).
   */
  async writeEntryWithRollback<T>(params: {
    entryId: string
    sensitivity: SecretVaultSensitivity
    plaintext: string
    persistMetadata: () => Promise<T>
  }): Promise<T> {
    const rootPath = this.getRootPath()
    const storeKey = buildVaultSecureStoreKey(params.entryId)
    const previousPayload = await this.secureStore.getValueStrict(
      rootPath,
      storeKey,
      VAULT_SECURE_STORE_PURPOSE
    )

    const encodedPayload = this.encodePayloadForTier(
      params.entryId,
      params.sensitivity,
      params.plaintext
    )

    const written = await this.secureStore.setValue(
      rootPath,
      storeKey,
      encodedPayload,
      VAULT_SECURE_STORE_PURPOSE
    )
    if (!written) {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Failed to persist encrypted secret payload'
      )
    }

    try {
      return await params.persistMetadata()
    } catch (error) {
      // Fail-closed rollback so we never leave an orphan ciphertext or half-written state.
      await this.secureStore
        .setValue(rootPath, storeKey, previousPayload, VAULT_SECURE_STORE_PURPOSE)
        .catch(() => false)
      throw error
    }
  }

  /**
   * Re-encrypts an existing persisted secret when its sensitivity tier changes
   * (`standard` <-> `locked`) with rollback protection if metadata persistence fails.
   */
  async rewrapEntryWithRollback<T>(params: {
    entryId: string
    fromSensitivity: SecretVaultSensitivity
    toSensitivity: SecretVaultSensitivity
    persistMetadata: () => Promise<T>
  }): Promise<T> {
    const plaintext = await this.readPersistedSecret(params.entryId, params.fromSensitivity)
    if (plaintext === null) {
      throw new SecretVaultError(
        SecretVaultErrorCode.SecretMissing,
        'Persisted secret material is missing'
      )
    }
    return await this.writeEntryWithRollback({
      entryId: params.entryId,
      sensitivity: params.toSensitivity,
      plaintext,
      persistMetadata: params.persistMetadata
    })
  }

  async readPersistedSecret(
    entryId: string,
    sensitivity: SecretVaultSensitivity
  ): Promise<string | null> {
    const rootPath = this.getRootPath()
    const storeKey = buildVaultSecureStoreKey(entryId)
    let outer: string | null
    try {
      outer = await this.secureStore.getValueStrict(rootPath, storeKey, VAULT_SECURE_STORE_PURPOSE)
    } catch {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Failed to decrypt secret envelope'
      )
    }

    if (outer === null) return null
    if (sensitivity === 'standard') {
      return outer
    }

    const inner = parseLockedInnerEnvelope(outer)
    if (!inner) {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Locked secret envelope is invalid'
      )
    }

    const kek = this.requireMasterKek()
    const entrySalt = Buffer.from(inner.entrySalt, 'base64')
    if (entrySalt.byteLength !== SALT_BYTES) {
      throw new SecretVaultError(SecretVaultErrorCode.StorageError, 'Locked secret salt is invalid')
    }

    const entryKey = deriveEntryKeyFromKek(kek, entryId, entrySalt)
    let plaintextBuf: Buffer | undefined
    try {
      plaintextBuf = decryptAesGcm(entryKey, inner, `vault:${entryId}`)
      return plaintextBuf.toString('utf8')
    } catch {
      throw new SecretVaultError(
        SecretVaultErrorCode.PassphraseInvalid,
        'Failed to decrypt locked secret entry'
      )
    } finally {
      entryKey.fill(0)
      plaintextBuf?.fill(0)
    }
  }

  async deletePersistedSecret(entryId: string): Promise<boolean> {
    const rootPath = this.getRootPath()
    const storeKey = buildVaultSecureStoreKey(entryId)
    return await this.secureStore.setValue(rootPath, storeKey, null, VAULT_SECURE_STORE_PURPOSE)
  }

  async clearMasterVerifier(): Promise<boolean> {
    this.lockMaster()
    const rootPath = this.getRootPath()
    return await this.secureStore.setValue(
      rootPath,
      VAULT_MASTER_VERIFIER_KEY,
      null,
      VAULT_MASTER_VERIFIER_PURPOSE
    )
  }

  // --- Ephemeral tier (in-memory zeroed Buffer only) ---

  setEphemeral(
    keyName: string,
    plaintext: string,
    options: { ttlMs?: number; singleUse?: boolean } = {}
  ): number {
    this.purgeExpiredEphemeral()
    this.deleteEphemeral(keyName)

    const ttlMs = Math.min(
      VAULT_MAX_EPHEMERAL_TTL_MS,
      Math.max(1_000, Math.floor(options.ttlMs ?? VAULT_DEFAULT_EPHEMERAL_TTL_MS))
    )
    const expiresAt = this.clock.now() + ttlMs
    this.ephemeral.set(keyName, {
      buf: Buffer.from(plaintext, 'utf8'),
      expiresAt,
      singleUse: options.singleUse !== false
    })
    return expiresAt
  }

  hasEphemeral(keyName: string): { present: boolean; expiresAt?: number } {
    this.purgeExpiredEphemeral()
    const entry = this.ephemeral.get(keyName)
    if (!entry) return { present: false }
    return { present: true, expiresAt: entry.expiresAt }
  }

  /**
   * Reads an ephemeral secret; if `singleUse` (default true), zeroes and removes
   * its Buffer immediately on consumption.
   */
  consumeEphemeral(keyName: string): string | null {
    this.purgeExpiredEphemeral()
    const entry = this.ephemeral.get(keyName)
    if (!entry) return null
    const value = entry.buf.toString('utf8')
    if (entry.singleUse) {
      entry.buf.fill(0)
      this.ephemeral.delete(keyName)
    }
    return value
  }

  deleteEphemeral(keyName: string): void {
    const entry = this.ephemeral.get(keyName)
    if (!entry) return
    entry.buf.fill(0)
    this.ephemeral.delete(keyName)
  }

  purgeExpiredEphemeral(): void {
    const now = this.clock.now()
    for (const [keyName, entry] of this.ephemeral.entries()) {
      if (now >= entry.expiresAt) {
        entry.buf.fill(0)
        this.ephemeral.delete(keyName)
      }
    }
  }

  clearAllEphemeral(): void {
    for (const entry of this.ephemeral.values()) {
      entry.buf.fill(0)
    }
    this.ephemeral.clear()
  }

  /** Zeroes all in-memory secret material (ephemeral Buffers + master KEK). */
  zeroAllMemory(): void {
    this.clearAllEphemeral()
    this.lockMaster()
  }
}
