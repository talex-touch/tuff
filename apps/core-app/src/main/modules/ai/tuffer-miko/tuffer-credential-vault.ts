/**
 * L052: Tuffer credential vault (`local-secret` AES-256-GCM) & automated local-CA
 * mTLS Worker certificate lifecycle (issuance, dual-cert rotation, instant revocation).
 *
 * Security invariants:
 * - ZERO OS Keychain / Electron `safeStorage` usage.
 * - All channel credentials (`bot_token`, `app_secret`, QR tokens) & local CA private keys
 *   live exclusively in `secure-store.ts` (`local-secret` AES-256-GCM) under namespace
 *   `tuffer.channel.*` / `tuffer.mtls.*`.
 * - Legacy plaintext `secrets/credentials.json` is migrated atomically and securely shredded
 *   (overwritten with random bytes before unlink).
 * - Worker mTLS client certificates use SHA-256 DER fingerprints matching `tuffer-link`'s
 *   64-hex `certificate_sha256` contract, supporting zero-downtime dual-cert rotation grace
 *   windows and sub-second revocation.
 */

import { Buffer } from 'node:buffer'
import {
  createHash,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  randomBytes,
  timingSafeEqual
} from 'node:crypto'
import { chmod, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { createLogger } from '../../../utils/logger'
import {
  deleteSecureStoreValuesByPrefix,
  getSecureStoreValueStrict,
  setSecureStoreValue
} from '../../../utils/secure-store'
import { TufferMikoError, TufferMikoErrorCode } from './types'

const vaultLog = createLogger('TufferMiko').child('CredentialVault')

export const TUFFER_CHANNEL_SECRET_PREFIX = 'tuffer.channel.'
export const TUFFER_MTLS_SECRET_PREFIX = 'tuffer.mtls.'
export const DEFAULT_CERT_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_ROTATION_THRESHOLD_MS = 48 * 60 * 60 * 1000
export const DEFAULT_GRACE_PERIOD_MS = 10 * 60 * 1000

const SAFE_SEGMENT_RE = /^[a-z0-9._-]{1,48}$/i

function normalizeSegment(value: string, label: string): string {
  const trimmed = value.trim()
  if (!SAFE_SEGMENT_RE.test(trimmed)) {
    throw new TufferMikoError(
      TufferMikoErrorCode.INVALID_ARGUMENT,
      `Invalid ${label} segment for credential store key`
    )
  }
  return trimmed.toLowerCase()
}

export function buildTufferChannelSecretKey(
  channelType: string,
  accountId: string,
  field: string
): string {
  const c = normalizeSegment(channelType, 'channelType')
  const a = normalizeSegment(accountId, 'accountId')
  const f = normalizeSegment(field, 'field')
  const key = `${TUFFER_CHANNEL_SECRET_PREFIX}${c}.${a}.${f}`
  if (key.length > 80) {
    const digest = createHash('sha256').update(`${c}:${a}:${f}`, 'utf8').digest('hex').slice(0, 24)
    return `${TUFFER_CHANNEL_SECRET_PREFIX}${c.slice(0, 12)}.${digest}`
  }
  return key
}

export interface TufferCredentialStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  clearNamespace(prefix: string): Promise<number>
}

/**
 * Production CredentialStore backed directly by Tuff's `secure-store.ts` (`local-secret` AES-256-GCM).
 */
export class LocalSecretTufferCredentialStore implements TufferCredentialStore {
  constructor(private readonly rootPath: string) {}

  async get(key: string): Promise<string | null> {
    return getSecureStoreValueStrict(this.rootPath, key, 'tuffer-miko', (msg, err) => {
      vaultLog.warn(`Credential read warning: ${msg}`, { error: err })
    })
  }

  async set(key: string, value: string): Promise<void> {
    if (!value || !value.trim()) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        'Credential value must be non-empty'
      )
    }
    const ok = await setSecureStoreValue(this.rootPath, key, value, 'tuffer-miko', (msg, err) => {
      vaultLog.warn(`Credential write warning: ${msg}`, { error: err })
    })
    if (!ok) {
      throw new TufferMikoError(
        TufferMikoErrorCode.CREDENTIAL_POLICY_BLOCKED,
        `Failed to persist encrypted credential for key ${key}`
      )
    }
  }

  async delete(key: string): Promise<void> {
    const ok = await setSecureStoreValue(this.rootPath, key, null, 'tuffer-miko')
    if (!ok) {
      throw new TufferMikoError(
        TufferMikoErrorCode.CREDENTIAL_POLICY_BLOCKED,
        `Failed to delete encrypted credential for key ${key}`
      )
    }
  }

  async clearNamespace(prefix: string): Promise<number> {
    return deleteSecureStoreValuesByPrefix(this.rootPath, prefix)
  }
}

export interface LegacyMigrationResult {
  migratedKeys: string[]
  shreddedLegacyFile: boolean
  skippedInvalidEntries: number
}

/**
 * Migrates legacy plaintext `secrets/credentials.json` (used by `tuffer/plugin/connect.js`)
 * into encrypted `local-secret` storage, then securely shreds and removes the plaintext file.
 */
export async function migrateLegacyPlaintextCredentialsFile(
  legacyFilePath: string,
  store: TufferCredentialStore
): Promise<LegacyMigrationResult> {
  const fileStat = await stat(legacyFilePath).catch(() => null)
  if (!fileStat || !fileStat.isFile()) {
    return { migratedKeys: [], shreddedLegacyFile: false, skippedInvalidEntries: 0 }
  }

  const raw = await readFile(legacyFilePath, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new TufferMikoError(
      TufferMikoErrorCode.INVALID_ARGUMENT,
      'Legacy credentials.json is malformed JSON; refusing destructive migration'
    )
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TufferMikoError(
      TufferMikoErrorCode.INVALID_ARGUMENT,
      'Legacy credentials.json root must be a JSON object'
    )
  }

  const migratedKeys: string[] = []
  let skippedInvalidEntries = 0

  const entries = Object.entries(parsed as Record<string, unknown>)
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawValue === 'string' && rawValue.trim().length > 0) {
      const normalizedKey = rawKey.startsWith(TUFFER_CHANNEL_SECRET_PREFIX)
        ? rawKey
        : buildTufferChannelSecretKey('legacy', 'default', rawKey.replace(/[^a-z0-9._-]/gi, '_'))
      await store.set(normalizedKey, rawValue)
      migratedKeys.push(normalizedKey)
    } else if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      const nestedEntries = Object.entries(rawValue as Record<string, unknown>)
      for (const [field, fieldVal] of nestedEntries) {
        if (typeof fieldVal === 'string' && fieldVal.trim().length > 0) {
          const parts = rawKey.split(':')
          const channel = parts[0] || 'legacy'
          const account = parts[1] || 'default'
          const storeKey = buildTufferChannelSecretKey(
            channel.replace(/[^a-z0-9._-]/gi, '_'),
            account.replace(/[^a-z0-9._-]/gi, '_'),
            field.replace(/[^a-z0-9._-]/gi, '_')
          )
          await store.set(storeKey, fieldVal)
          migratedKeys.push(storeKey)
        } else {
          skippedInvalidEntries += 1
        }
      }
    } else {
      skippedInvalidEntries += 1
    }
  }

  // Securely overwrite plaintext file with random bytes + zeroes before unlinking.
  const byteLength = Math.max(Buffer.byteLength(raw, 'utf8'), 64)
  await chmod(legacyFilePath, 0o600).catch(() => undefined)
  await writeFile(legacyFilePath, randomBytes(byteLength))
  await writeFile(legacyFilePath, Buffer.alloc(byteLength, 0))
  await unlink(legacyFilePath)

  return {
    migratedKeys,
    shreddedLegacyFile: true,
    skippedInvalidEntries
  }
}

/* -------------------------------------------------------------------------- */
/* Minimal Self-Contained DER X.509v3 Certificate Builder (ECDSA P-256)       */
/* -------------------------------------------------------------------------- */

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len])
  const bytes: number[] = []
  let remaining = len
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff)
    remaining >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

function derSequence(items: readonly Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items))
}

function derSet(items: readonly Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items))
}

function derInteger(buf: Buffer): Buffer {
  let trimmed = buf
  while (trimmed.length > 1 && trimmed[0] === 0x00 && (trimmed[1]! & 0x80) === 0) {
    trimmed = trimmed.subarray(1)
  }
  if (trimmed[0]! & 0x80) {
    trimmed = Buffer.concat([Buffer.from([0x00]), trimmed])
  }
  return derTag(0x02, trimmed)
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out: number[] = [parts[0]! * 40 + parts[1]!]
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i]!
    const enc: number[] = [val & 0x7f]
    val >>= 7
    while (val > 0) {
      enc.unshift((val & 0x7f) | 0x80)
      val >>= 7
    }
    out.push(...enc)
  }
  return derTag(0x06, Buffer.from(out))
}

function derUtf8(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, 'utf8'))
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]))
}

function derGeneralizedTime(ms: number): Buffer {
  const d = new Date(ms)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  const str =
    `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  return derTag(0x18, Buffer.from(str, 'ascii'))
}

function derCommonName(cn: string): Buffer {
  // OID 2.5.4.3 = id-at-commonName
  return derSequence([derSet([derSequence([derOid('2.5.4.3'), derUtf8(cn)])])])
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64').replace(/.{1,64}/g, '$&\n')
  return `-----BEGIN ${label}-----\n${b64}-----END ${label}-----\n`
}

function signX509Certificate(input: {
  serialBytes: Buffer
  issuerCn: string
  subjectCn: string
  subjectPublicKeySpkiDer: Buffer
  issuerPrivateKeyPem: string
  notBeforeMs: number
  notAfterMs: number
  isCa: boolean
}): { der: Buffer; pem: string; sha256Fingerprint: string } {
  // OID 1.2.840.10045.4.3.2 = ecdsa-with-SHA256
  const sigAlg = derSequence([derOid('1.2.840.10045.4.3.2')])
  const version = derTag(0xa0, derInteger(Buffer.from([0x02]))) // v3
  const serial = derInteger(input.serialBytes)
  const issuer = derCommonName(input.issuerCn)
  const validity = derSequence([
    derGeneralizedTime(input.notBeforeMs),
    derGeneralizedTime(input.notAfterMs)
  ])
  const subject = derCommonName(input.subjectCn)

  // BasicConstraints extension (OID 2.5.29.19)
  const bcValue = input.isCa ? derSequence([derTag(0x01, Buffer.from([0xff]))]) : derSequence([])
  const basicConstraintsExt = derSequence([
    derOid('2.5.29.19'),
    derTag(0x01, Buffer.from([0xff])), // critical
    derTag(0x04, bcValue)
  ])
  const extensions = derTag(0xa3, derSequence([basicConstraintsExt]))

  const tbsCertificate = derSequence([
    version,
    serial,
    sigAlg,
    issuer,
    validity,
    subject,
    input.subjectPublicKeySpkiDer,
    extensions
  ])

  const signer = createSign('SHA256')
  signer.update(tbsCertificate)
  signer.end()
  const signature = signer.sign(createPrivateKey(input.issuerPrivateKeyPem))

  const certDer = derSequence([tbsCertificate, sigAlg, derBitString(signature)])
  const sha256Fingerprint = createHash('sha256').update(certDer).digest('hex')
  return {
    der: certDer,
    pem: toPem('CERTIFICATE', certDer),
    sha256Fingerprint
  }
}

export interface IssuedWorkerCertificate {
  workerId: string
  certPem: string
  privateKeyPem: string
  caCertPem: string
  fingerprintSha256: string
  issuedAt: number
  expiresAt: number
}

export interface WorkerCertState {
  workerId: string
  activeFingerprint: string
  activeExpiresAt: number
  previousFingerprint?: string
  previousGraceUntil?: number
  revokedFingerprints: Set<string>
}

export interface WorkerUpsertHook {
  (payload: {
    workerId: string
    certificateSha256: string
    previousCertificateSha256?: string
    graceUntil?: number
  }): Promise<void> | void
}

/**
 * Local private CA persisted in `local-secret` (`TufferCredentialStore`) that issues,
 * rotates (with dual-cert zero-downtime grace window), and instantly revokes mTLS worker
 * client certificates for `tuffer-link`.
 */
export class LocalMtlsAuthority {
  private readonly workers = new Map<string, WorkerCertState>()
  private caPrivateKeyPem: string | null = null
  private caCertPem: string | null = null
  private readonly now: () => number

  constructor(
    private readonly store: TufferCredentialStore,
    private readonly options: {
      now?: () => number
      certValidityMs?: number
      rotationThresholdMs?: number
      gracePeriodMs?: number
      onWorkerUpsert?: WorkerUpsertHook
    } = {}
  ) {
    this.now = options.now ?? (() => Date.now())
  }

  async ensureCa(): Promise<{ caCertPem: string }> {
    if (this.caPrivateKeyPem && this.caCertPem) {
      return { caCertPem: this.caCertPem }
    }
    const existingKey = await this.store.get(`${TUFFER_MTLS_SECRET_PREFIX}ca.private_key`)
    const existingCert = await this.store.get(`${TUFFER_MTLS_SECRET_PREFIX}ca.cert`)
    if (existingKey && existingCert) {
      this.caPrivateKeyPem = existingKey
      this.caCertPem = existingCert
      return { caCertPem: existingCert }
    }

    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1'
    })
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
    const nowMs = this.now()
    const caCert = signX509Certificate({
      serialBytes: randomBytes(16),
      issuerCn: 'Tuff Local Tuffer mTLS CA',
      subjectCn: 'Tuff Local Tuffer mTLS CA',
      subjectPublicKeySpkiDer: Buffer.from(spkiDer),
      issuerPrivateKeyPem: privateKeyPem,
      notBeforeMs: nowMs - 60_000,
      notAfterMs: nowMs + 365 * 24 * 60 * 60 * 1000,
      isCa: true
    })

    await this.store.set(`${TUFFER_MTLS_SECRET_PREFIX}ca.private_key`, privateKeyPem)
    await this.store.set(`${TUFFER_MTLS_SECRET_PREFIX}ca.cert`, caCert.pem)
    this.caPrivateKeyPem = privateKeyPem
    this.caCertPem = caCert.pem
    return { caCertPem: caCert.pem }
  }

  async issueWorkerCertificate(workerId: string): Promise<IssuedWorkerCertificate> {
    const cleanWorkerId = normalizeSegment(workerId, 'workerId')
    const { caCertPem } = await this.ensureCa()
    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1'
    })
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
    const issuedAt = this.now()
    const validityMs = this.options.certValidityMs ?? DEFAULT_CERT_VALIDITY_MS
    const expiresAt = issuedAt + validityMs

    const signed = signX509Certificate({
      serialBytes: randomBytes(16),
      issuerCn: 'Tuff Local Tuffer mTLS CA',
      subjectCn: `tuffer-worker:${cleanWorkerId}`,
      subjectPublicKeySpkiDer: Buffer.from(spkiDer),
      issuerPrivateKeyPem: this.caPrivateKeyPem!,
      notBeforeMs: issuedAt - 60_000,
      notAfterMs: expiresAt,
      isCa: false
    })

    const existing = this.workers.get(cleanWorkerId)
    const graceMs = this.options.gracePeriodMs ?? DEFAULT_GRACE_PERIOD_MS
    const previousFingerprint = existing?.activeFingerprint
    const previousGraceUntil = previousFingerprint ? issuedAt + graceMs : undefined

    const nextState: WorkerCertState = {
      workerId: cleanWorkerId,
      activeFingerprint: signed.sha256Fingerprint,
      activeExpiresAt: expiresAt,
      previousFingerprint,
      previousGraceUntil,
      revokedFingerprints: existing ? new Set(existing.revokedFingerprints) : new Set()
    }
    this.workers.set(cleanWorkerId, nextState)

    await this.store.set(`${TUFFER_MTLS_SECRET_PREFIX}worker.${cleanWorkerId}.key`, privateKeyPem)
    await this.store.set(`${TUFFER_MTLS_SECRET_PREFIX}worker.${cleanWorkerId}.cert`, signed.pem)

    if (this.options.onWorkerUpsert) {
      await this.options.onWorkerUpsert({
        workerId: cleanWorkerId,
        certificateSha256: signed.sha256Fingerprint,
        ...(previousFingerprint
          ? { previousCertificateSha256: previousFingerprint, graceUntil: previousGraceUntil }
          : {})
      })
    }

    return {
      workerId: cleanWorkerId,
      certPem: signed.pem,
      privateKeyPem,
      caCertPem,
      fingerprintSha256: signed.sha256Fingerprint,
      issuedAt,
      expiresAt
    }
  }

  needsRotation(workerId: string): boolean {
    const cleanWorkerId = normalizeSegment(workerId, 'workerId')
    const state = this.workers.get(cleanWorkerId)
    if (!state) return true
    const threshold = this.options.rotationThresholdMs ?? DEFAULT_ROTATION_THRESHOLD_MS
    return state.activeExpiresAt - this.now() <= threshold
  }

  async rotateIfNeeded(workerId: string): Promise<IssuedWorkerCertificate | null> {
    if (!this.needsRotation(workerId)) return null
    return this.issueWorkerCertificate(workerId)
  }

  revokeFingerprint(workerId: string, fingerprintSha256: string): boolean {
    const cleanWorkerId = normalizeSegment(workerId, 'workerId')
    const state = this.workers.get(cleanWorkerId)
    if (!state) return false
    const normalized = fingerprintSha256.trim().toLowerCase()
    state.revokedFingerprints.add(normalized)
    if (state.previousFingerprint === normalized) {
      state.previousFingerprint = undefined
      state.previousGraceUntil = undefined
    }
    if (state.activeFingerprint === normalized) {
      state.activeExpiresAt = 0
    }
    return true
  }

  /**
   * Constant-time verification of presented 64-hex SHA-256 certificate fingerprint.
   * Accepts active cert (unexpired, unrevoked) OR previous cert during grace window.
   */
  verifyCertificateFingerprint(workerId: string, presentedSha256: string): boolean {
    const cleanWorkerId = normalizeSegment(workerId, 'workerId')
    const state = this.workers.get(cleanWorkerId)
    if (!state) return false
    const normalized = presentedSha256.trim().toLowerCase()
    if (!/^[a-f0-9]{64}$/.test(normalized)) return false
    if (state.revokedFingerprints.has(normalized)) return false

    const nowMs = this.now()
    const presentedBuf = Buffer.from(normalized, 'hex')

    const activeValid =
      state.activeExpiresAt > nowMs &&
      timingSafeEqual(presentedBuf, Buffer.from(state.activeFingerprint, 'hex'))

    const prevValid =
      typeof state.previousFingerprint === 'string' &&
      typeof state.previousGraceUntil === 'number' &&
      state.previousGraceUntil > nowMs &&
      timingSafeEqual(presentedBuf, Buffer.from(state.previousFingerprint, 'hex'))

    return activeValid || prevValid
  }

  getWorkerState(workerId: string): Readonly<WorkerCertState> | null {
    const state = this.workers.get(normalizeSegment(workerId, 'workerId'))
    return state ?? null
  }
}
