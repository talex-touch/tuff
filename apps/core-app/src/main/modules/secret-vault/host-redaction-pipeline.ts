import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { StreamSecretRedactor, VAULT_REDACTED_PLACEHOLDER } from './redactor'
import { VAULT_OUTPUT_MAX_BYTES } from './types'

/**
 * Shared credential regex patterns for defense-in-depth scrubbing of outputs that may
 * contain secrets not explicitly registered in the current session's active vault bindings
 * (e.g. CI logs, terminal output, Git diffs, or diagnostic bundles).
 */
const GENERIC_CREDENTIAL_PATTERNS: readonly RegExp[] = [
  // GitHub classic & fine-grained PATs, OAuth, installation, refresh tokens
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g,
  // OpenAI / Anthropic / Stripe / xAI / Groq / HuggingFace style API keys
  /\bsk-(?:proj-|ant-api\d{2}-|live-|test-)?[A-Za-z0-9_-]{20,200}\b/g,
  // AWS Access Key IDs
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // Slack tokens
  /\bxox[baprs]-[0-9A-Za-z-]{10,120}\b/g,
  // JWTs (header.payload.signature with base64url segments)
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  // Bearer tokens in headers/logs (preserve header name, redact token)
  /(?<=Authorization:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  // Private key PEM blocks
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g
]

export type RedactionChannel =
  | 'vault'
  | 'tool-gateway'
  | 'herdr'
  | 'artifacts'
  | 'ci-logs'
  | 'diagnostics'
  | 'browser-qa'

export interface ActiveSecretRegistration {
  readonly scopeId: string
  readonly fingerprint: string
  readonly expiresAt: number | null
}

export interface RedactionResult {
  readonly text: string
  readonly redactedCount: number
  readonly truncated: boolean
  readonly originalBytes: number
  readonly outputBytes: number
}

interface ActiveSecretRecord {
  readonly scopeId: string
  readonly fingerprint: string
  readonly buf: Buffer
  readonly expiresAt: number | null
}

/**
 * Truncates UTF-8 text to `maxBytes` without splitting multi-byte UTF-8 sequences
 * or UTF-16 surrogate pairs.
 */
export function truncateUtf8Safe(
  text: string,
  maxBytes: number = VAULT_OUTPUT_MAX_BYTES
): { text: string; truncated: boolean; outputBytes: number } {
  const originalBytes = Buffer.byteLength(text, 'utf8')
  if (originalBytes <= maxBytes) {
    return { text, truncated: false, outputBytes: originalBytes }
  }
  const suffix = '\n...[truncated]'
  const suffixBytes = Buffer.byteLength(suffix, 'utf8')
  const budget = Math.max(0, maxBytes - suffixBytes)
  const buf = Buffer.from(text, 'utf8')
  let end = Math.min(budget, buf.length)
  // Step back over UTF-8 continuation bytes (10xxxxxx) to avoid splitting a code point.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  // Check if the byte at `end - 1` starts a multi-byte sequence that doesn't fit.
  if (end > 0) {
    let lead = end - 1
    while (lead >= 0 && (buf[lead]! & 0xc0) === 0x80) {
      lead -= 1
    }
    if (lead >= 0) {
      const first = buf[lead]!
      const expectedLen =
        (first & 0x80) === 0
          ? 1
          : (first & 0xe0) === 0xc0
            ? 2
            : (first & 0xf0) === 0xe0
              ? 3
              : (first & 0xf8) === 0xf0
                ? 4
                : 1
      if (lead + expectedLen > end) {
        end = lead
      }
    }
  }
  let sliced = buf.subarray(0, end).toString('utf8')
  // Strip trailing lone high surrogate if present.
  if (sliced.length > 0) {
    const lastCode = sliced.charCodeAt(sliced.length - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      sliced = sliced.slice(0, -1)
    }
  }
  const finalText = sliced + suffix
  return {
    text: finalText,
    truncated: true,
    outputBytes: Buffer.byteLength(finalText, 'utf8')
  }
}

/**
 * Host-wide unified streaming & batch secret redaction pipeline (`L106`).
 *
 * Maintains an in-memory registry of active vault/ephemeral secrets (zeroed on release/expiry
 * and never persisted to disk or logs), applies sliding-window `StreamSecretRedactor` plus
 * generic credential scrubbing across all host output channels (`vault`, `tool-gateway`,
 * `herdr`, `artifacts`, `ci-logs`, `diagnostics`, `browser-qa`), and strictly enforces
 * **redact-before-truncate** ordering.
 */
export class HostRedactionPipeline {
  private readonly activeSecrets = new Map<string, ActiveSecretRecord>()
  private readonly now: () => number

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? (() => Date.now())
  }

  /**
   * Registers an active secret value in memory for cross-channel redaction.
   * Returns a non-sensitive SHA-256 fingerprint (never the plaintext).
   */
  registerActiveSecret(
    scopeId: string,
    plaintext: string,
    ttlMs?: number | null
  ): ActiveSecretRegistration {
    const normalizedScope = scopeId.trim() || 'global'
    const fingerprint = createHash('sha256').update(plaintext, 'utf8').digest('hex').slice(0, 16)
    const mapKey = `${normalizedScope}:${fingerprint}`
    const existing = this.activeSecrets.get(mapKey)
    if (existing) {
      existing.buf.fill(0)
    }
    const expiresAt =
      typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0
        ? this.now() + Math.floor(ttlMs)
        : null
    this.activeSecrets.set(mapKey, {
      scopeId: normalizedScope,
      fingerprint,
      buf: Buffer.from(plaintext, 'utf8'),
      expiresAt
    })
    return { scopeId: normalizedScope, fingerprint, expiresAt }
  }

  /** Zeroes and removes all registered secrets for a given scope. */
  releaseScope(scopeId: string): number {
    let removed = 0
    for (const [key, record] of this.activeSecrets.entries()) {
      if (record.scopeId === scopeId) {
        record.buf.fill(0)
        this.activeSecrets.delete(key)
        removed += 1
      }
    }
    return removed
  }

  /** Zeroes and removes all registered secrets across all scopes (e.g. Kill-Switch). */
  clearAll(): number {
    let removed = 0
    for (const record of this.activeSecrets.values()) {
      record.buf.fill(0)
      removed += 1
    }
    this.activeSecrets.clear()
    return removed
  }

  /** Lists non-sensitive metadata for active registered secrets (zero plaintext). */
  listActiveMetadata(): ActiveSecretRegistration[] {
    this.pruneExpired()
    return Array.from(this.activeSecrets.values()).map((entry) => ({
      scopeId: entry.scopeId,
      fingerprint: entry.fingerprint,
      expiresAt: entry.expiresAt
    }))
  }

  private pruneExpired(): void {
    const current = this.now()
    for (const [key, record] of this.activeSecrets.entries()) {
      if (record.expiresAt !== null && current >= record.expiresAt) {
        record.buf.fill(0)
        this.activeSecrets.delete(key)
      }
    }
  }

  private collectActiveSecretValues(extraSecrets?: readonly string[]): string[] {
    this.pruneExpired()
    const values: string[] = []
    for (const record of this.activeSecrets.values()) {
      values.push(record.buf.toString('utf8'))
    }
    if (extraSecrets) {
      for (const secret of extraSecrets) {
        if (typeof secret === 'string' && secret.length > 0) {
          values.push(secret)
        }
      }
    }
    return values
  }

  /**
   * Creates a streaming redactor that scrubs both registered active secrets (and their
   * raw/Base64/URL/JSON variants across arbitrary chunk boundaries) and generic token patterns.
   */
  createStreamRedactor(options?: {
    channel?: RedactionChannel
    extraSecrets?: readonly string[]
  }): {
    write: (chunk: string) => string
    flush: () => string
    getRedactedCount: () => number
  } {
    const activeValues = this.collectActiveSecretValues(options?.extraSecrets)
    const streamRedactor = new StreamSecretRedactor(activeValues)
    let genericRedactedCount = 0
    let genericTail = ''
    // Hold back 256 chars for cross-chunk generic token pattern matching (covers JWT/PAT/keys).
    const GENERIC_HOLDBACK = 256

    const scrubGeneric = (input: string): string => {
      let current = input
      for (const regex of GENERIC_CREDENTIAL_PATTERNS) {
        regex.lastIndex = 0
        current = current.replace(regex, () => {
          genericRedactedCount += 1
          return VAULT_REDACTED_PLACEHOLDER
        })
      }
      return current
    }

    return {
      write(chunk: string): string {
        if (!chunk) return ''
        const afterKnown = streamRedactor.write(chunk)
        if (!afterKnown) return ''
        const combined = genericTail + afterKnown
        if (combined.length <= GENERIC_HOLDBACK) {
          genericTail = combined
          return ''
        }
        const scrubbed = scrubGeneric(combined)
        if (scrubbed.length <= GENERIC_HOLDBACK) {
          genericTail = scrubbed
          return ''
        }
        const emitEnd = scrubbed.length - GENERIC_HOLDBACK
        genericTail = scrubbed.slice(emitEnd)
        return scrubbed.slice(0, emitEnd)
      },
      flush(): string {
        const tailKnown = streamRedactor.flush()
        const combined = genericTail + tailKnown
        genericTail = ''
        if (!combined) return ''
        return scrubGeneric(combined)
      },
      getRedactedCount(): number {
        return streamRedactor.getRedactedCount() + genericRedactedCount
      }
    }
  }

  /**
   * Redacts a complete string (strictly **redact before truncate** per `secret-vault-contracts.md` §6.2).
   */
  redactText(
    input: string,
    options?: {
      channel?: RedactionChannel
      extraSecrets?: readonly string[]
      maxBytes?: number
    }
  ): RedactionResult {
    const originalBytes = Buffer.byteLength(input, 'utf8')
    const stream = this.createStreamRedactor({
      channel: options?.channel,
      extraSecrets: options?.extraSecrets
    })
    const redacted = stream.write(input) + stream.flush()
    const maxBytes = options?.maxBytes ?? VAULT_OUTPUT_MAX_BYTES
    const { text, truncated, outputBytes } = truncateUtf8Safe(redacted, maxBytes)
    return {
      text,
      redactedCount: stream.getRedactedCount(),
      truncated,
      originalBytes,
      outputBytes
    }
  }
}

export const hostRedactionPipeline = new HostRedactionPipeline()
