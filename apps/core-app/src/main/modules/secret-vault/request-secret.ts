import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { hostRedactionPipeline, type HostRedactionPipeline } from './host-redaction-pipeline'
import {
  SecretVaultError,
  SecretVaultErrorCode,
  systemVaultClock,
  VAULT_DEFAULT_EPHEMERAL_TTL_MS,
  VAULT_MAX_EPHEMERAL_TTL_MS,
  type SecretVaultClock
} from './types'

export const REQUEST_SECRET_MAX_FIELDS = 8
export const REQUEST_SECRET_MIN_TIMEOUT_MS = 1_000
export const REQUEST_SECRET_MAX_TIMEOUT_MS = 3_600_000
export const REQUEST_SECRET_DEFAULT_TIMEOUT_MS = 120_000
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export type RequestSecretDeliveryMode = 'secretRef' | 'file'

export interface RequestSecretField {
  readonly name: string
  readonly label: string
  readonly placeholder?: string
  /** When false, renders visible input (e.g. username/email); defaults to true (masked). */
  readonly secret?: boolean
}

export interface RequestSecretInput {
  readonly label: string
  readonly reason: string
  readonly delivery?: RequestSecretDeliveryMode
  readonly fields?: readonly RequestSecretField[]
  readonly placeholder?: string
  readonly url?: string
  /** Optional already-pasted secret in current thread for single-use handoff (no card). */
  readonly value?: string
  readonly timeoutMs?: number
  readonly clientRequestId?: string
}

export interface NormalizedRequestSecretField {
  readonly name: string
  readonly label: string
  readonly placeholder?: string
  readonly secret: boolean
}

export interface RequestSecretPromptPayload {
  readonly label: string
  readonly reason: string
  readonly delivery: RequestSecretDeliveryMode
  readonly fields: readonly NormalizedRequestSecretField[]
  readonly url?: string
  readonly timeoutMs: number
}

export interface RequestSecretPromptResponse {
  readonly approved: boolean
  readonly values?: Record<string, string>
}

export type RequestSecretPromptHandler = (
  payload: RequestSecretPromptPayload,
  signal?: AbortSignal
) => Promise<RequestSecretPromptResponse>

export interface RequestSecretOutcome {
  readonly delivery: RequestSecretDeliveryMode
  /** Present when single-value secretRef delivery succeeded. */
  readonly secretRef?: string
  /** Present when multi-field secretRef delivery succeeded (`field.name -> secretRef`). */
  readonly secretRefs?: Record<string, string>
  /** Present when single-value file delivery succeeded (`0600` ephemeral path). */
  readonly file?: string
  /** Present when multi-field file delivery succeeded (`field.name -> 0600 path`). */
  readonly files?: Record<string, string>
  readonly expiresAt: number
  readonly deduplicated?: boolean
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Validates optional sign-in/setup URL for the secret card button.
 * Only `https:` URLs are permitted (blocks `javascript:`, `file:`, `data:`, plain `http:`).
 */
export function validateSecretCardSignInUrl(rawUrl: unknown): string | undefined {
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') return undefined
  if (typeof rawUrl !== 'string') {
    throw new SecretVaultError(SecretVaultErrorCode.InvalidInput, 'Sign-in url must be a string')
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SecretVaultError(SecretVaultErrorCode.InvalidInput, 'Invalid sign-in url')
  }
  if (parsed.protocol !== 'https:') {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'Sign-in url must use https:// protocol'
    )
  }
  return parsed.toString()
}

export function normalizeRequestSecretInput(input: RequestSecretInput): RequestSecretPromptPayload {
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 120) : ''
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 240) : ''
  if (!label) {
    throw new SecretVaultError(SecretVaultErrorCode.InvalidInput, 'label is required')
  }
  if (!reason) {
    throw new SecretVaultError(SecretVaultErrorCode.InvalidInput, 'reason is required')
  }
  const delivery: RequestSecretDeliveryMode =
    input.delivery === 'file'
      ? 'file'
      : input.delivery === undefined || input.delivery === 'secretRef'
        ? 'secretRef'
        : (() => {
            throw new SecretVaultError(
              SecretVaultErrorCode.InvalidInput,
              `Unsupported delivery mode: ${String(input.delivery)}`
            )
          })()

  const rawTimeout = input.timeoutMs ?? REQUEST_SECRET_DEFAULT_TIMEOUT_MS
  if (
    typeof rawTimeout !== 'number' ||
    !Number.isFinite(rawTimeout) ||
    rawTimeout < REQUEST_SECRET_MIN_TIMEOUT_MS ||
    rawTimeout > REQUEST_SECRET_MAX_TIMEOUT_MS
  ) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      `timeoutMs must be between ${REQUEST_SECRET_MIN_TIMEOUT_MS} and ${REQUEST_SECRET_MAX_TIMEOUT_MS}`
    )
  }

  const url = validateSecretCardSignInUrl(input.url)

  const normalizedFields: Array<{
    name: string
    label: string
    placeholder?: string
    secret: boolean
  }> = []

  if (input.fields !== undefined) {
    if (
      !Array.isArray(input.fields) ||
      input.fields.length < 1 ||
      input.fields.length > REQUEST_SECRET_MAX_FIELDS
    ) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        `fields must contain between 1 and ${REQUEST_SECRET_MAX_FIELDS} entries`
      )
    }
    const seen = new Set<string>()
    for (const field of input.fields) {
      const name = typeof field?.name === 'string' ? field.name.trim() : ''
      const fieldLabel = typeof field?.label === 'string' ? field.label.trim().slice(0, 120) : ''
      if (!FIELD_NAME_PATTERN.test(name)) {
        throw new SecretVaultError(
          SecretVaultErrorCode.InvalidInput,
          `Invalid field name "${name}"`
        )
      }
      if (!fieldLabel) {
        throw new SecretVaultError(
          SecretVaultErrorCode.InvalidInput,
          `Field "${name}" requires a non-empty label`
        )
      }
      if (seen.has(name)) {
        throw new SecretVaultError(
          SecretVaultErrorCode.InvalidInput,
          `Duplicate field name "${name}"`
        )
      }
      seen.add(name)
      normalizedFields.push({
        name,
        label: fieldLabel,
        ...(typeof field.placeholder === 'string'
          ? { placeholder: field.placeholder.slice(0, 120) }
          : {}),
        secret: field.secret !== false
      })
    }
  } else {
    normalizedFields.push({
      name: 'value',
      label,
      ...(typeof input.placeholder === 'string'
        ? { placeholder: input.placeholder.slice(0, 120) }
        : {}),
      secret: true
    })
  }

  return {
    label,
    reason,
    delivery,
    fields: normalizedFields,
    ...(url ? { url } : {}),
    timeoutMs: Math.floor(rawTimeout)
  }
}

/**
 * Renders the CSP-hardened, physically separated multi-field JIT secret collection card HTML
 * supporting 1–8 single-line inputs (with per-field `secret: true|false` masking) and an
 * optional validated `https://` sign-in guidance button (`L104`).
 */
export function buildMultiFieldSecretCardHtml(
  payload: RequestSecretPromptPayload,
  nonce: string,
  submitToken: string
): string {
  const fieldsHtml = payload.fields
    .map((field, index) => {
      const inputType = field.secret ? 'password' : 'text'
      const placeholderAttr = field.placeholder
        ? ` placeholder="${escapeHtml(field.placeholder)}"`
        : ''
      const autofocusAttr = index === 0 ? ' autofocus' : ''
      const badge = field.secret ? 'Masked' : 'Visible'
      return `
        <div class="field-row">
          <label class="field-label" for="field-${escapeHtml(field.name)}">
            <span>${escapeHtml(field.label)}</span>
            <span class="field-badge" data-secret="${String(field.secret)}">${badge}</span>
          </label>
          <input
            id="field-${escapeHtml(field.name)}"
            data-field-name="${escapeHtml(field.name)}"
            type="${inputType}"
            autocomplete="off"
            spellcheck="false"
            required${placeholderAttr}${autofocusAttr}
          />
        </div>`
    })
    .join('\n')

  const signInButton = payload.url
    ? `<a class="signin-link" href="${escapeHtml(payload.url)}" target="_blank" rel="noopener noreferrer">Open Sign-In / Setup Page</a>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(nonce)}'; connect-src tuff-vault-prompt:;" />
  <title>${escapeHtml(payload.label)}</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #101217; color: #f3f5fa; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; background: #101217; }
    .zone-verified { background: #181c24; padding: 10px 12px; border-radius: 8px; box-shadow: inset 0 0 0 1px rgba(96,165,250,.35); }
    .zone-unverified { background: #15171d; padding: 10px 12px; border-radius: 8px; box-shadow: inset 0 0 0 1px rgba(255,255,255,.08); color: #a4adbe; }
    .field-row { display: flex; flex-direction: column; gap: 5px; margin-bottom: 10px; }
    .field-label { display: flex; justify-content: space-between; font-size: 12px; color: #cbd5e1; }
    .field-badge { font-size: 11px; color: #94a3b8; }
    input { width: 100%; padding: 8px 10px; border-radius: 7px; border: 1px solid rgba(255,255,255,.16); background: #0b0d11; color: #f8fafc; font-family: ui-monospace, monospace; }
    .signin-link { display: inline-block; font-size: 12px; color: #7dd3fc; text-decoration: none; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px; }
    button { height: 34px; padding: 0 14px; border-radius: 8px; border: 0; font-size: 13px; cursor: pointer; }
    .btn-deny { background: #232833; color: #e2e8f0; }
    .btn-approve { background: #2563eb; color: #fff; }
  </style>
</head>
<body>
  <section class="zone-verified" data-zone="host-verified">
    <div><strong>${escapeHtml(payload.label)}</strong> · Delivery: <code>${escapeHtml(payload.delivery)}</code></div>
    ${signInButton}
  </section>
  <section class="zone-unverified" data-zone="caller-declared">
    <div>${escapeHtml(payload.reason)}</div>
  </section>
  <form id="secretCardForm">
    ${fieldsHtml}
    <div class="actions">
      <button type="button" id="denyBtn" class="btn-deny">Cancel (Esc)</button>
      <button type="submit" id="approveBtn" class="btn-approve">Submit</button>
    </div>
  </form>
  <script nonce="${escapeHtml(nonce)}">
    const SUBMIT_TOKEN = ${JSON.stringify(submitToken)};
    let submitted = false;
    async function sendDecision(decision) {
      if (submitted) return;
      submitted = true;
      document.querySelectorAll('input').forEach((el) => { el.value = ''; });
      await fetch('tuff-vault-prompt://prompt/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vault-prompt-token': SUBMIT_TOKEN },
        body: JSON.stringify(decision)
      });
    }
    document.getElementById('denyBtn').addEventListener('click', () => { void sendDecision({ approved: false }); });
    document.getElementById('secretCardForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const values = {};
      document.querySelectorAll('input[data-field-name]').forEach((el) => {
        values[el.getAttribute('data-field-name')] = el.value;
      });
      void sendDecision({ approved: true, values });
    });
  </script>
</body>
</html>`
}

interface StoredSecretRef {
  readonly ref: string
  readonly buf: Buffer
  readonly expiresAt: number
  readonly redactionScopeId: string
  consumed: boolean
}

interface EphemeralFileLease {
  readonly leaseId: string
  readonly dirPath: string
  readonly files: Record<string, string>
  readonly expiresAt: number
  readonly redactionScopeId: string
  shredded: boolean
}

/**
 * Overwrites an ephemeral secret file with zero bytes before unlinking to prevent
 * leftover plaintext on disk after command execution or expiry.
 */
async function shredFile(filePath: string): Promise<void> {
  try {
    const stat = await fs.lstat(filePath)
    if (stat.isFile() && stat.size > 0) {
      const zeros = Buffer.alloc(Math.min(stat.size, 64 * 1024), 0)
      const handle = await fs.open(filePath, 'r+')
      try {
        let written = 0
        while (written < stat.size) {
          const chunkLen = Math.min(zeros.length, stat.size - written)
          await handle.write(zeros, 0, chunkLen, written)
          written += chunkLen
        }
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
  } catch {
    // File may already have been unlinked.
  }
  await fs.unlink(filePath).catch(() => undefined)
}

export interface RequestSecretBrokerOptions {
  readonly promptHandler: RequestSecretPromptHandler
  readonly isKillSwitchActive?: () => boolean
  readonly redactor?: HostRedactionPipeline
  readonly clock?: SecretVaultClock
  readonly tempRootDir?: string
  readonly ephemeralTtlMs?: number
}

/**
 * Host-owned `request_secret` Broker (`L104`):
 * - Multi-field single-card JIT collection (`fields[1..8]`, `secret: true|false`)
 * - Validated `https://` sign-in link button
 * - `clientRequestId` idempotent deduplication (prevents double-prompting on retries)
 * - Dual delivery: single-use zeroed memory `secretRef` OR `0600` auto-shred ephemeral `file`
 * - Kill-Switch immediate purge of all active refs and ephemeral files
 */
export class RequestSecretBroker {
  private readonly promptHandler: RequestSecretPromptHandler
  private readonly isKillSwitchActive: () => boolean
  private readonly redactor: HostRedactionPipeline
  private readonly clock: SecretVaultClock
  private readonly tempRootDir: string
  private readonly ephemeralTtlMs: number

  private readonly refs = new Map<string, StoredSecretRef>()
  private readonly fileLeases = new Map<string, EphemeralFileLease>()
  private readonly idempotencyCache = new Map<
    string,
    { outcome: RequestSecretOutcome; expiresAt: number }
  >()

  constructor(options: RequestSecretBrokerOptions) {
    this.promptHandler = options.promptHandler
    this.isKillSwitchActive = options.isKillSwitchActive ?? (() => false)
    this.redactor = options.redactor ?? hostRedactionPipeline
    this.clock = options.clock ?? systemVaultClock
    this.tempRootDir = options.tempRootDir ?? os.tmpdir()
    this.ephemeralTtlMs = Math.min(
      VAULT_MAX_EPHEMERAL_TTL_MS,
      Math.max(10_000, options.ephemeralTtlMs ?? VAULT_DEFAULT_EPHEMERAL_TTL_MS)
    )
  }

  private assertNotKillSwitched(): void {
    if (this.isKillSwitchActive()) {
      throw new SecretVaultError(
        SecretVaultErrorCode.KillSwitchActive,
        'Secret Vault Kill-Switch is active'
      )
    }
  }

  async requestSecret(
    input: RequestSecretInput,
    signal?: AbortSignal
  ): Promise<RequestSecretOutcome> {
    this.assertNotKillSwitched()
    await this.pruneExpired()

    const payload = normalizeRequestSecretInput(input)
    const clientRequestId = input.clientRequestId?.trim()
    if (clientRequestId) {
      const cached = this.idempotencyCache.get(clientRequestId)
      if (cached && cached.expiresAt > this.clock.now()) {
        return { ...cached.outcome, deduplicated: true }
      }
      this.idempotencyCache.delete(clientRequestId)
    }

    let collectedValues: Record<string, string>
    if (typeof input.value === 'string' && input.value.length > 0 && !input.fields) {
      // Pasted value in current thread: no card opened (T3 `request_secret.value` parity).
      collectedValues = { value: input.value }
    } else {
      const response = await this.promptHandler(payload, signal)
      this.assertNotKillSwitched()
      if (!response.approved || !response.values) {
        throw new SecretVaultError(
          SecretVaultErrorCode.UserDenied,
          'User declined secret collection card'
        )
      }
      collectedValues = {}
      for (const field of payload.fields) {
        const val = response.values[field.name]
        if (typeof val !== 'string' || val.length === 0) {
          throw new SecretVaultError(
            SecretVaultErrorCode.InvalidInput,
            `Missing collected value for field "${field.name}"`
          )
        }
        collectedValues[field.name] = val
      }
    }

    const expiresAt = this.clock.now() + this.ephemeralTtlMs
    const isMultiField = Array.isArray(input.fields) && input.fields.length > 0
    const redactionScopeId = `req-secret:${randomUUID()}`

    // Register secret fields with the unified host redaction pipeline immediately.
    for (const field of payload.fields) {
      const val = collectedValues[field.name]
      if (val && field.secret) {
        this.redactor.registerActiveSecret(redactionScopeId, val, this.ephemeralTtlMs)
      }
    }

    let outcome: RequestSecretOutcome
    if (payload.delivery === 'file') {
      const lease = await this.createEphemeralFileLease(
        collectedValues,
        expiresAt,
        redactionScopeId
      )
      outcome = isMultiField
        ? { delivery: 'file', files: { ...lease.files }, expiresAt }
        : { delivery: 'file', file: lease.files.value!, expiresAt }
    } else {
      const refMap: Record<string, string> = {}
      for (const field of payload.fields) {
        const refId = `sref_${randomBytes(16).toString('hex')}`
        this.refs.set(refId, {
          ref: refId,
          buf: Buffer.from(collectedValues[field.name]!, 'utf8'),
          expiresAt,
          redactionScopeId,
          consumed: false
        })
        refMap[field.name] = refId
      }
      outcome = isMultiField
        ? { delivery: 'secretRef', secretRefs: refMap, expiresAt }
        : { delivery: 'secretRef', secretRef: refMap.value!, expiresAt }
    }

    if (clientRequestId) {
      this.idempotencyCache.set(clientRequestId, { outcome, expiresAt })
    }
    return outcome
  }

  /**
   * Host-only single-use consumption of a `secretRef`.
   * Zeroes the underlying memory Buffer immediately upon first consume.
   */
  consumeSecretRef(refId: string): string {
    this.assertNotKillSwitched()
    const entry = this.refs.get(refId)
    if (!entry || entry.consumed || entry.expiresAt <= this.clock.now()) {
      if (entry) {
        entry.buf.fill(0)
        this.refs.delete(refId)
      }
      throw new SecretVaultError(
        SecretVaultErrorCode.SecretMissing,
        'Secret reference is missing, expired, or already consumed'
      )
    }
    const plaintext = entry.buf.toString('utf8')
    entry.consumed = true
    entry.buf.fill(0)
    this.refs.delete(refId)
    return plaintext
  }

  /**
   * Shreds and deletes all `0600` ephemeral files belonging to a delivered file path (or lease).
   */
  async releaseFileDelivery(filePathOrLeaseId: string): Promise<boolean> {
    for (const [leaseId, lease] of this.fileLeases.entries()) {
      const matches =
        leaseId === filePathOrLeaseId || Object.values(lease.files).includes(filePathOrLeaseId)
      if (!matches) continue
      await this.shredLease(lease)
      this.fileLeases.delete(leaseId)
      return true
    }
    return false
  }

  /** Immediately zeroes all in-memory refs and shreds all ephemeral files (Kill-Switch / shutdown). */
  async purgeAll(): Promise<void> {
    for (const entry of this.refs.values()) {
      entry.buf.fill(0)
      this.redactor.releaseScope(entry.redactionScopeId)
    }
    this.refs.clear()
    this.idempotencyCache.clear()

    const leases = Array.from(this.fileLeases.values())
    this.fileLeases.clear()
    for (const lease of leases) {
      await this.shredLease(lease)
    }
  }

  async pruneExpired(): Promise<void> {
    const now = this.clock.now()
    for (const [id, entry] of this.refs.entries()) {
      if (entry.expiresAt <= now) {
        entry.buf.fill(0)
        this.refs.delete(id)
        this.redactor.releaseScope(entry.redactionScopeId)
      }
    }
    for (const [key, item] of this.idempotencyCache.entries()) {
      if (item.expiresAt <= now) {
        this.idempotencyCache.delete(key)
      }
    }
    for (const [leaseId, lease] of this.fileLeases.entries()) {
      if (lease.expiresAt <= now) {
        await this.shredLease(lease)
        this.fileLeases.delete(leaseId)
      }
    }
  }

  private async createEphemeralFileLease(
    values: Record<string, string>,
    expiresAt: number,
    redactionScopeId: string
  ): Promise<EphemeralFileLease> {
    const leaseId = randomUUID()
    const dirPath = await fs.mkdtemp(path.join(this.tempRootDir, 'tuff-secret-file-'))
    if (process.platform !== 'win32') {
      await fs.chmod(dirPath, 0o700).catch(() => undefined)
    }

    const files: Record<string, string> = {}
    try {
      for (const [fieldName, value] of Object.entries(values)) {
        const safeName = fieldName.replace(/[^A-Za-z0-9_.-]/g, '_')
        const filePath = path.join(dirPath, `${safeName}.secret`)
        const handle = await fs.open(filePath, 'wx', 0o600)
        try {
          await handle.writeFile(value, 'utf8')
          await handle.sync()
        } finally {
          await handle.close()
        }
        if (process.platform !== 'win32') {
          await fs.chmod(filePath, 0o600).catch(() => undefined)
        }
        files[fieldName] = filePath
      }
    } catch (error) {
      for (const filePath of Object.values(files)) {
        await shredFile(filePath)
      }
      await fs.rm(dirPath, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }

    const lease: EphemeralFileLease = {
      leaseId,
      dirPath,
      files,
      expiresAt,
      redactionScopeId,
      shredded: false
    }
    this.fileLeases.set(leaseId, lease)
    return lease
  }

  private async shredLease(lease: EphemeralFileLease): Promise<void> {
    if (lease.shredded) return
    lease.shredded = true
    for (const filePath of Object.values(lease.files)) {
      await shredFile(filePath)
    }
    await fs.rm(lease.dirPath, { recursive: true, force: true }).catch(() => undefined)
    this.redactor.releaseScope(lease.redactionScopeId)
  }
}
