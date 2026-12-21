import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue,
  wrapSecureStoreValue,
  type SecureStoreBackend
} from '../../utils/secure-store'

export const SYNC_PAYLOAD_CRYPTO_VERSION = 'enc:v1'
export const SYNC_PAYLOAD_KEY_TYPE = 'sync-payload.v1'

const SYNC_PAYLOAD_KEY_SECURE_KEY = 'sync.payload-key.v1'
const SYNC_PAYLOAD_KEYRING_SECURE_KEY = 'sync.payload-keyring.v1'
const SYNC_PAYLOAD_REGISTERED_KEY_SECURE_KEY = 'sync.payload-key.v1.registered'
const SYNC_PAYLOAD_KEY_PURPOSE = 'sync-payload-key'
const LEGACY_SYNC_PAYLOAD_PREFIX = 'b64:'
const AES_256_KEY_BYTES = 32
const AES_GCM_NONCE_BYTES = 12
const AES_GCM_TAG_BYTES = 16
const MAX_RETAINED_HISTORICAL_KEYS = 32

export class SyncPayloadCryptoError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'SyncPayloadCryptoError'
  }
}

export interface SyncPayloadCryptoStore {
  isAvailable: () => boolean
  getValue: (key: string) => Promise<string | null>
  setValue: (key: string, value: string | null) => Promise<boolean>
  wrapValue?: (value: string) =>
    | { backend: Exclude<SecureStoreBackend, 'unavailable'> | string; value: string }
    | null
    | Promise<{
        backend: Exclude<SecureStoreBackend, 'unavailable'> | string
        value: string
      } | null>
}

export interface EncryptedSyncPayload {
  payloadEnc: string
  keyId: string
  cryptoVersion: typeof SYNC_PAYLOAD_CRYPTO_VERSION
}

export interface DecryptedSyncPayload {
  rawText: string
  requiresMigrationRewrite: boolean
}

export interface SyncPayloadKeyRegistration {
  keyType: typeof SYNC_PAYLOAD_KEY_TYPE
  keyId: string
  encryptedKey: string
}

export interface SyncPayloadKeyRotationResult {
  previousKeyId: string | null
  activeKeyId: string
  retiredKeyIds: string[]
  revokedKeyIds: string[]
  rotatedAt: string
}

export interface SyncPayloadKeyRevocationResult {
  revokedKeyId: string
  activeKeyId: string
  autoRotated: boolean
  revokedKeyIds: string[]
}

export interface SyncPayloadKeyringStatus {
  activeKeyId: string
  retiredKeyIds: string[]
  revokedKeyIds: string[]
}

export interface ReencryptedSnapshotItem {
  itemId: string
  qualifiedName?: string
  payloadEnc: string
  keyId: string
  cryptoVersion: typeof SYNC_PAYLOAD_CRYPTO_VERSION
  previousKeyId: string | null
  reencrypted: boolean
  rawText?: string
}

export interface ReencryptSnapshotsBatchResult<
  T extends { itemId: string; payloadEnc: string; qualifiedName?: string }
> {
  items: Array<
    T & {
      payloadEnc: string
      keyId: string
      cryptoVersion: typeof SYNC_PAYLOAD_CRYPTO_VERSION
      previousKeyId: string | null
      reencrypted: boolean
    }
  >
  reencryptedCount: number
  skippedCount: number
  failed: Array<{ itemId: string; code: string; message: string }>
}

interface SyncPayloadEnvelopeV1 {
  v: 1
  alg: 'A256GCM'
  kid: string
  n: string
  c: string
  t: string
}

interface StoredKeyEntry {
  raw: string
  createdAt: string
  status: 'active' | 'retired'
}

interface StoredKeyringStateV1 {
  version: 1
  activeKeyId: string
  keys: Record<string, StoredKeyEntry>
  revokedKeyIds: string[]
}

function toBase64(value: Uint8Array): string {
  return Buffer.from(value).toString('base64')
}

function fromBase64(value: string): Buffer {
  return Buffer.from(value, 'base64')
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function deriveKeyId(key: Buffer): string {
  return sha256Hex(key).slice(0, 32)
}

function decodeValidKey(raw: string): { key: Buffer; keyId: string } {
  const key = fromBase64(raw)
  if (key.byteLength !== AES_256_KEY_BYTES) {
    throw new SyncPayloadCryptoError(
      'SYNC_PAYLOAD_KEY_INVALID',
      'Stored sync payload key is invalid'
    )
  }
  return {
    key,
    keyId: deriveKeyId(key)
  }
}

function parseEnvelope(payloadEnc: string): SyncPayloadEnvelopeV1 {
  const encoded = payloadEnc.slice(`${SYNC_PAYLOAD_CRYPTO_VERSION}:`.length)
  if (!encoded) {
    throw new SyncPayloadCryptoError('SYNC_PAYLOAD_INVALID_ENVELOPE', 'Missing payload envelope')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(fromBase64(encoded).toString('utf-8'))
  } catch (error) {
    throw new SyncPayloadCryptoError(
      'SYNC_PAYLOAD_INVALID_ENVELOPE',
      error instanceof Error ? error.message : 'Invalid payload envelope'
    )
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new SyncPayloadCryptoError('SYNC_PAYLOAD_INVALID_ENVELOPE', 'Invalid payload envelope')
  }

  const envelope = parsed as Partial<SyncPayloadEnvelopeV1>
  if (
    envelope.v !== 1 ||
    envelope.alg !== 'A256GCM' ||
    typeof envelope.kid !== 'string' ||
    typeof envelope.n !== 'string' ||
    typeof envelope.c !== 'string' ||
    typeof envelope.t !== 'string'
  ) {
    throw new SyncPayloadCryptoError('SYNC_PAYLOAD_INVALID_ENVELOPE', 'Invalid payload envelope')
  }

  return envelope as SyncPayloadEnvelopeV1
}

function assertBase64DecodedLength(
  value: string,
  expectedLength: number,
  code: string,
  label: string
): Buffer {
  const decoded = fromBase64(value)
  if (decoded.byteLength !== expectedLength) {
    throw new SyncPayloadCryptoError(code, `${label} has invalid length`)
  }
  return decoded
}

function parseStoredKeyring(raw: string | null): StoredKeyringStateV1 | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredKeyringStateV1>
    if (
      parsed?.version !== 1 ||
      typeof parsed.activeKeyId !== 'string' ||
      !parsed.activeKeyId ||
      !parsed.keys ||
      typeof parsed.keys !== 'object'
    ) {
      return null
    }
    const keys: Record<string, StoredKeyEntry> = {}
    for (const [kid, entry] of Object.entries(parsed.keys)) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.raw !== 'string' ||
        typeof entry.createdAt !== 'string' ||
        (entry.status !== 'active' && entry.status !== 'retired')
      ) {
        continue
      }
      keys[kid] = {
        raw: entry.raw,
        createdAt: entry.createdAt,
        status: entry.status
      }
    }
    if (!keys[parsed.activeKeyId]) {
      return null
    }
    const revokedKeyIds = Array.isArray(parsed.revokedKeyIds)
      ? Array.from(
          new Set(
            parsed.revokedKeyIds.filter(
              (item): item is string => typeof item === 'string' && item.trim().length > 0
            )
          )
        )
      : []
    return {
      version: 1,
      activeKeyId: parsed.activeKeyId,
      keys,
      revokedKeyIds
    }
  } catch {
    return null
  }
}

export function inspectSyncPayloadEnvelopeKeyId(payloadEnc: string): string | null {
  const normalized = payloadEnc.trim()
  if (!normalized.startsWith(`${SYNC_PAYLOAD_CRYPTO_VERSION}:`)) {
    return null
  }
  try {
    return parseEnvelope(normalized).kid
  } catch {
    return null
  }
}

export class SyncPayloadCrypto {
  constructor(private readonly store: SyncPayloadCryptoStore) {}

  private assertStoreAvailable(): void {
    if (!this.store.isAvailable()) {
      throw new SyncPayloadCryptoError(
        'SYNC_SECURE_STORE_UNAVAILABLE',
        'Secure storage is required for sync payload encryption'
      )
    }
  }

  private async persistKeyring(state: StoredKeyringStateV1): Promise<void> {
    const activeEntry = state.keys[state.activeKeyId]
    if (!activeEntry) {
      throw new SyncPayloadCryptoError(
        'SYNC_PAYLOAD_KEY_INVALID',
        'Active sync payload key is missing from keyring'
      )
    }

    // Bound historical retired keys so keyring size stays finite.
    const retiredEntries = Object.entries(state.keys)
      .filter(([kid, entry]) => kid !== state.activeKeyId && entry.status === 'retired')
      .sort((a, b) => a[1].createdAt.localeCompare(b[1].createdAt))
    while (retiredEntries.length > MAX_RETAINED_HISTORICAL_KEYS) {
      const oldest = retiredEntries.shift()
      if (oldest) {
        delete state.keys[oldest[0]]
      }
    }

    const persistedKeyring = await this.store.setValue(
      SYNC_PAYLOAD_KEYRING_SECURE_KEY,
      JSON.stringify(state)
    )
    const persistedLegacy = await this.store.setValue(SYNC_PAYLOAD_KEY_SECURE_KEY, activeEntry.raw)
    if (!persistedKeyring || !persistedLegacy) {
      throw new SyncPayloadCryptoError(
        'SYNC_SECURE_STORE_UNAVAILABLE',
        'Failed to persist sync payload keyring'
      )
    }
  }

  private async loadOrInitKeyring(): Promise<StoredKeyringStateV1> {
    this.assertStoreAvailable()

    const rawKeyring = await this.store.getValue(SYNC_PAYLOAD_KEYRING_SECURE_KEY)
    const parsedKeyring = parseStoredKeyring(rawKeyring)
    if (parsedKeyring) {
      // Validate active key material
      decodeValidKey(parsedKeyring.keys[parsedKeyring.activeKeyId].raw)
      return parsedKeyring
    }

    const now = new Date().toISOString()
    let rawLegacy = await this.store.getValue(SYNC_PAYLOAD_KEY_SECURE_KEY)
    if (!rawLegacy) {
      rawLegacy = toBase64(randomBytes(AES_256_KEY_BYTES))
    }
    const { keyId } = decodeValidKey(rawLegacy)
    const initialState: StoredKeyringStateV1 = {
      version: 1,
      activeKeyId: keyId,
      keys: {
        [keyId]: {
          raw: rawLegacy,
          createdAt: now,
          status: 'active'
        }
      },
      revokedKeyIds: []
    }
    await this.persistKeyring(initialState)
    return initialState
  }

  private async hasAnyInitializedKey(): Promise<boolean> {
    const rawKeyring = await this.store.getValue(SYNC_PAYLOAD_KEYRING_SECURE_KEY)
    if (parseStoredKeyring(rawKeyring)) return true
    const rawLegacy = await this.store.getValue(SYNC_PAYLOAD_KEY_SECURE_KEY)
    return Boolean(rawLegacy)
  }

  private async requireActiveKey(): Promise<{ key: Buffer; keyId: string; raw: string }> {
    const keyring = await this.loadOrInitKeyring()
    const activeEntry = keyring.keys[keyring.activeKeyId]
    const { key, keyId } = decodeValidKey(activeEntry.raw)
    return {
      key,
      keyId,
      raw: activeEntry.raw
    }
  }

  async getKeyringStatus(): Promise<SyncPayloadKeyringStatus> {
    const keyring = await this.loadOrInitKeyring()
    const retiredKeyIds = Object.entries(keyring.keys)
      .filter(([kid, entry]) => kid !== keyring.activeKeyId && entry.status === 'retired')
      .map(([kid]) => kid)
    return {
      activeKeyId: keyring.activeKeyId,
      retiredKeyIds,
      revokedKeyIds: [...keyring.revokedKeyIds]
    }
  }

  /**
   * Rotates the active `enc:v1` AES-256-GCM key to a newly generated `kid`.
   * Historical keys stay in the keyring as `retired` so previously encrypted items
   * remain decryptable until explicitly revoked via `revokeCompromisedKeyId()`.
   */
  async rotateSyncPayloadKey(): Promise<SyncPayloadKeyRotationResult> {
    const keyring = await this.loadOrInitKeyring()
    const previousKeyId = keyring.activeKeyId
    const rotatedAt = new Date().toISOString()

    // Generate a guaranteed-distinct new 32-byte key.
    let newRaw = toBase64(randomBytes(AES_256_KEY_BYTES))
    let decoded = decodeValidKey(newRaw)
    while (
      decoded.keyId === previousKeyId ||
      Boolean(keyring.keys[decoded.keyId]) ||
      keyring.revokedKeyIds.includes(decoded.keyId)
    ) {
      newRaw = toBase64(randomBytes(AES_256_KEY_BYTES))
      decoded = decodeValidKey(newRaw)
    }

    if (keyring.keys[previousKeyId]) {
      keyring.keys[previousKeyId] = {
        ...keyring.keys[previousKeyId],
        status: 'retired'
      }
    }
    keyring.activeKeyId = decoded.keyId
    keyring.keys[decoded.keyId] = {
      raw: newRaw,
      createdAt: rotatedAt,
      status: 'active'
    }

    await this.persistKeyring(keyring)
    // Clear registration marker so the next sync cycle registers/rotates the new key with Nexus.
    await this.store.setValue(SYNC_PAYLOAD_REGISTERED_KEY_SECURE_KEY, null)

    const retiredKeyIds = Object.entries(keyring.keys)
      .filter(([kid, entry]) => kid !== keyring.activeKeyId && entry.status === 'retired')
      .map(([kid]) => kid)

    return {
      previousKeyId,
      activeKeyId: keyring.activeKeyId,
      retiredKeyIds,
      revokedKeyIds: [...keyring.revokedKeyIds],
      rotatedAt
    }
  }

  /**
   * Permanently revokes a compromised `kid` and strips its key material from the keyring.
   * If `oldKid` is currently active, automatically rotates to a fresh active key first.
   */
  async revokeCompromisedKeyId(oldKid: string): Promise<SyncPayloadKeyRevocationResult> {
    const normalizedKid = typeof oldKid === 'string' ? oldKid.trim() : ''
    if (!normalizedKid) {
      throw new SyncPayloadCryptoError(
        'SYNC_PAYLOAD_KEY_INVALID',
        'A non-empty key id is required for revocation'
      )
    }

    let keyring = await this.loadOrInitKeyring()
    let autoRotated = false

    if (keyring.activeKeyId === normalizedKid) {
      await this.rotateSyncPayloadKey()
      keyring = await this.loadOrInitKeyring()
      autoRotated = true
    }

    delete keyring.keys[normalizedKid]
    if (!keyring.revokedKeyIds.includes(normalizedKid)) {
      keyring.revokedKeyIds.push(normalizedKid)
    }

    await this.persistKeyring(keyring)

    return {
      revokedKeyId: normalizedKid,
      activeKeyId: keyring.activeKeyId,
      autoRotated,
      revokedKeyIds: [...keyring.revokedKeyIds]
    }
  }

  async encrypt(rawText: string): Promise<EncryptedSyncPayload> {
    const { key, keyId } = await this.requireActiveKey()
    try {
      const nonce = randomBytes(AES_GCM_NONCE_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, nonce, {
        authTagLength: AES_GCM_TAG_BYTES
      })
      const ciphertext = Buffer.concat([cipher.update(rawText, 'utf-8'), cipher.final()])
      const tag = cipher.getAuthTag()
      const envelope: SyncPayloadEnvelopeV1 = {
        v: 1,
        alg: 'A256GCM',
        kid: keyId,
        n: toBase64(nonce),
        c: toBase64(ciphertext),
        t: toBase64(tag)
      }
      return {
        payloadEnc: `${SYNC_PAYLOAD_CRYPTO_VERSION}:${toBase64(Buffer.from(JSON.stringify(envelope)))}`,
        keyId,
        cryptoVersion: SYNC_PAYLOAD_CRYPTO_VERSION
      }
    } finally {
      key.fill(0)
    }
  }

  async decrypt(payloadEnc: string): Promise<DecryptedSyncPayload> {
    const normalized = payloadEnc.trim()
    if (!normalized) {
      return { rawText: '', requiresMigrationRewrite: false }
    }

    if (normalized.startsWith(LEGACY_SYNC_PAYLOAD_PREFIX)) {
      if (!this.store.isAvailable()) {
        throw new SyncPayloadCryptoError(
          'SYNC_SECURE_STORE_UNAVAILABLE',
          'Secure storage is unavailable to verify sync payload encryption state'
        )
      }
      if (await this.hasAnyInitializedKey()) {
        throw new SyncPayloadCryptoError(
          'SYNC_PAYLOAD_PLAINTEXT_DOWNGRADE_REJECTED',
          'Unauthenticated b64 sync payloads are rejected once E2EE is initialized'
        )
      }
      const base64 = normalized.slice(LEGACY_SYNC_PAYLOAD_PREFIX.length)
      return { rawText: fromBase64(base64).toString('utf-8'), requiresMigrationRewrite: true }
    }

    if (!normalized.startsWith(`${SYNC_PAYLOAD_CRYPTO_VERSION}:`)) {
      throw new SyncPayloadCryptoError(
        'SYNC_PAYLOAD_UNSUPPORTED_FORMAT',
        'Unsupported sync payload format'
      )
    }

    const keyring = await this.loadOrInitKeyring()
    const envelope = parseEnvelope(normalized)

    if (keyring.revokedKeyIds.includes(envelope.kid)) {
      throw new SyncPayloadCryptoError(
        'SYNC_PAYLOAD_KEY_REVOKED',
        `Sync payload key "${envelope.kid}" has been revoked`
      )
    }

    const storedEntry = keyring.keys[envelope.kid]
    if (!storedEntry) {
      throw new SyncPayloadCryptoError(
        'SYNC_PAYLOAD_KEY_UNKNOWN',
        `Sync payload key "${envelope.kid}" is not present in keyring`
      )
    }

    const { key } = decodeValidKey(storedEntry.raw)
    try {
      const nonce = assertBase64DecodedLength(
        envelope.n,
        AES_GCM_NONCE_BYTES,
        'SYNC_PAYLOAD_INVALID_NONCE',
        'Sync payload nonce'
      )
      const tag = assertBase64DecodedLength(
        envelope.t,
        AES_GCM_TAG_BYTES,
        'SYNC_PAYLOAD_INVALID_TAG',
        'Sync payload tag'
      )
      const decipher = createDecipheriv('aes-256-gcm', key, nonce, {
        authTagLength: AES_GCM_TAG_BYTES
      })
      decipher.setAuthTag(tag)
      return {
        rawText: Buffer.concat([
          decipher.update(fromBase64(envelope.c)),
          decipher.final()
        ]).toString('utf-8'),
        requiresMigrationRewrite: envelope.kid !== keyring.activeKeyId
      }
    } catch (error) {
      if (error instanceof SyncPayloadCryptoError) {
        throw error
      }
      throw new SyncPayloadCryptoError(
        'SYNC_PAYLOAD_DECRYPT_FAILED',
        error instanceof Error ? error.message : 'Failed to decrypt sync payload'
      )
    } finally {
      key.fill(0)
    }
  }

  /**
   * Re-encrypts a single snapshot envelope with the current active `kid` if it was encrypted
   * under a retired `kid` (or legacy format before key init). Already-active envelopes are
   * skipped without redundant re-encryption.
   */
  async reencryptSnapshotWithActiveKey(snapshot: {
    itemId: string
    qualifiedName?: string
    payloadEnc: string
  }): Promise<ReencryptedSnapshotItem> {
    const keyring = await this.loadOrInitKeyring()
    const previousKeyId = inspectSyncPayloadEnvelopeKeyId(snapshot.payloadEnc)

    if (previousKeyId === keyring.activeKeyId) {
      return {
        itemId: snapshot.itemId,
        ...(snapshot.qualifiedName ? { qualifiedName: snapshot.qualifiedName } : {}),
        payloadEnc: snapshot.payloadEnc,
        keyId: keyring.activeKeyId,
        cryptoVersion: SYNC_PAYLOAD_CRYPTO_VERSION,
        previousKeyId,
        reencrypted: false
      }
    }

    const decrypted = await this.decrypt(snapshot.payloadEnc)
    const encrypted = await this.encrypt(decrypted.rawText)
    return {
      itemId: snapshot.itemId,
      ...(snapshot.qualifiedName ? { qualifiedName: snapshot.qualifiedName } : {}),
      payloadEnc: encrypted.payloadEnc,
      keyId: encrypted.keyId,
      cryptoVersion: encrypted.cryptoVersion,
      previousKeyId,
      reencrypted: true,
      rawText: decrypted.rawText
    }
  }

  /**
   * Incrementally re-encrypts a batch of encrypted snapshots using the active rotated `kid`.
   * Processes items in bounded slices so large sync stores can migrate incrementally without
   * blocking the event loop or failing the entire batch on a single revoked/corrupt item.
   */
  async reencryptSnapshotsBatchWithActiveKey<
    T extends { itemId: string; payloadEnc: string; qualifiedName?: string }
  >(
    snapshots: readonly T[],
    options?: { batchSize?: number }
  ): Promise<ReencryptSnapshotsBatchResult<T>> {
    const batchSize =
      options?.batchSize && Number.isFinite(options.batchSize) && options.batchSize >= 1
        ? Math.floor(options.batchSize)
        : 25

    const items: ReencryptSnapshotsBatchResult<T>['items'] = []
    const failed: ReencryptSnapshotsBatchResult<T>['failed'] = []
    let reencryptedCount = 0
    let skippedCount = 0

    for (let offset = 0; offset < snapshots.length; offset += batchSize) {
      const slice = snapshots.slice(offset, offset + batchSize)
      for (const snapshot of slice) {
        try {
          const result = await this.reencryptSnapshotWithActiveKey(snapshot)
          items.push({
            ...snapshot,
            payloadEnc: result.payloadEnc,
            keyId: result.keyId,
            cryptoVersion: result.cryptoVersion,
            previousKeyId: result.previousKeyId,
            reencrypted: result.reencrypted
          })
          if (result.reencrypted) {
            reencryptedCount += 1
          } else {
            skippedCount += 1
          }
        } catch (error) {
          const code =
            error instanceof SyncPayloadCryptoError ? error.code : 'SYNC_PAYLOAD_REENCRYPT_FAILED'
          failed.push({
            itemId: snapshot.itemId,
            code,
            message: error instanceof Error ? error.message : 'Failed to re-encrypt snapshot'
          })
        }
      }
    }

    return {
      items,
      reencryptedCount,
      skippedCount,
      failed
    }
  }

  async getRegistration(): Promise<SyncPayloadKeyRegistration | null> {
    const { keyId, raw } = await this.requireActiveKey()
    const registeredKeyId = await this.store.getValue(SYNC_PAYLOAD_REGISTERED_KEY_SECURE_KEY)
    if (registeredKeyId === keyId) {
      return null
    }

    const wrappedKey = await this.store.wrapValue?.(raw)
    if (!wrappedKey) {
      return null
    }

    return {
      keyType: SYNC_PAYLOAD_KEY_TYPE,
      keyId,
      encryptedKey: `${SYNC_PAYLOAD_CRYPTO_VERSION}:${wrappedKey.backend}:${wrappedKey.value}`
    }
  }

  async markRegistered(keyId: string): Promise<void> {
    await this.store.setValue(SYNC_PAYLOAD_REGISTERED_KEY_SECURE_KEY, keyId)
  }
}

let syncPayloadCryptoRootPath = ''

const runtimeSyncPayloadCrypto = new SyncPayloadCrypto({
  isAvailable: () =>
    Boolean(syncPayloadCryptoRootPath) && isSecureStoreAvailable(syncPayloadCryptoRootPath),
  getValue: async (key) => {
    if (!syncPayloadCryptoRootPath) {
      throw new SyncPayloadCryptoError(
        'SYNC_CRYPTO_ROOT_UNAVAILABLE',
        'Sync crypto root path is not ready'
      )
    }
    return getSecureStoreValue(syncPayloadCryptoRootPath, key, SYNC_PAYLOAD_KEY_PURPOSE)
  },
  setValue: async (key, value) => {
    if (!syncPayloadCryptoRootPath) {
      throw new SyncPayloadCryptoError(
        'SYNC_CRYPTO_ROOT_UNAVAILABLE',
        'Sync crypto root path is not ready'
      )
    }
    return setSecureStoreValue(syncPayloadCryptoRootPath, key, value, SYNC_PAYLOAD_KEY_PURPOSE)
  },
  wrapValue: async (value) => {
    if (!syncPayloadCryptoRootPath) {
      throw new SyncPayloadCryptoError(
        'SYNC_CRYPTO_ROOT_UNAVAILABLE',
        'Sync crypto root path is not ready'
      )
    }
    return await wrapSecureStoreValue(
      syncPayloadCryptoRootPath,
      SYNC_PAYLOAD_KEY_SECURE_KEY,
      value,
      SYNC_PAYLOAD_KEY_PURPOSE
    )
  }
})

export function setSyncPayloadCryptoRootPath(rootPath: string): void {
  syncPayloadCryptoRootPath = rootPath
}

export function encryptSyncPayload(rawText: string): Promise<EncryptedSyncPayload> {
  return runtimeSyncPayloadCrypto.encrypt(rawText)
}

export function decryptSyncPayload(payloadEnc: string): Promise<DecryptedSyncPayload> {
  return runtimeSyncPayloadCrypto.decrypt(payloadEnc)
}

export function getSyncPayloadKeyRegistration(): Promise<SyncPayloadKeyRegistration | null> {
  return runtimeSyncPayloadCrypto.getRegistration()
}

export async function markSyncPayloadKeyRegistered(keyId: string): Promise<void> {
  await runtimeSyncPayloadCrypto.markRegistered(keyId)
}

export function rotateSyncPayloadKey(): Promise<SyncPayloadKeyRotationResult> {
  return runtimeSyncPayloadCrypto.rotateSyncPayloadKey()
}

export function revokeCompromisedKeyId(oldKid: string): Promise<SyncPayloadKeyRevocationResult> {
  return runtimeSyncPayloadCrypto.revokeCompromisedKeyId(oldKid)
}

export function getSyncPayloadKeyringStatus(): Promise<SyncPayloadKeyringStatus> {
  return runtimeSyncPayloadCrypto.getKeyringStatus()
}

export function reencryptSnapshotWithActiveKey(snapshot: {
  itemId: string
  qualifiedName?: string
  payloadEnc: string
}): Promise<ReencryptedSnapshotItem> {
  return runtimeSyncPayloadCrypto.reencryptSnapshotWithActiveKey(snapshot)
}

export function reencryptSnapshotsBatchWithActiveKey<
  T extends { itemId: string; payloadEnc: string; qualifiedName?: string }
>(
  snapshots: readonly T[],
  options?: { batchSize?: number }
): Promise<ReencryptSnapshotsBatchResult<T>> {
  return runtimeSyncPayloadCrypto.reencryptSnapshotsBatchWithActiveKey(snapshots, options)
}
