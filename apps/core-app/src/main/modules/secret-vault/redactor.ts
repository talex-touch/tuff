import { Buffer } from 'node:buffer'
import { VAULT_MIN_SECRET_BYTES, VAULT_OUTPUT_MAX_BYTES } from './types'

export const VAULT_REDACTED_PLACEHOLDER = '[REDACTED]'

function jsonEscapeInner(value: string): string {
  const serialized = JSON.stringify(value)
  return serialized.slice(1, -1)
}

function addIfEligible(set: Set<string>, candidate: string): void {
  if (!candidate) return
  if (Buffer.byteLength(candidate, 'utf8') < VAULT_MIN_SECRET_BYTES) return
  set.add(candidate)
}

/**
 * Derives the variant set required by `secret-vault-contracts.md` §6.2:
 * raw, trimmed, UTF-8 Base64 (+ unpadded / url-safe), URL percent-encoded
 * (uppercase and lowercase hex), and JSON-escaped forms.
 */
export function buildSecretRedactionPatterns(secrets: readonly string[]): string[] {
  const unique = new Set<string>()

  for (const raw of secrets) {
    if (typeof raw !== 'string') continue
    if (Buffer.byteLength(raw, 'utf8') < VAULT_MIN_SECRET_BYTES) continue

    const baseCandidates = [raw]
    const trimmed = raw.trim()
    if (
      trimmed &&
      trimmed !== raw &&
      Buffer.byteLength(trimmed, 'utf8') >= VAULT_MIN_SECRET_BYTES
    ) {
      baseCandidates.push(trimmed)
    }

    for (const candidate of baseCandidates) {
      addIfEligible(unique, candidate)

      const b64 = Buffer.from(candidate, 'utf8').toString('base64')
      addIfEligible(unique, b64)
      const b64Unpadded = b64.replace(/=+$/, '')
      addIfEligible(unique, b64Unpadded)
      const b64Url = Buffer.from(candidate, 'utf8').toString('base64url')
      addIfEligible(unique, b64Url)

      try {
        const urlEncoded = encodeURIComponent(candidate)
        addIfEligible(unique, urlEncoded)
        const urlEncodedLower = urlEncoded.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase())
        addIfEligible(unique, urlEncodedLower)
      } catch {
        // Malformed surrogate sequences are still covered by raw and base64 variants.
      }

      addIfEligible(unique, jsonEscapeInner(candidate))
    }
  }

  return Array.from(unique).sort((a, b) => b.length - a.length)
}

/**
 * Sliding-window streaming secret redactor with a `maxPatternLength - 1` tail buffer.
 *
 * Guarantees that secrets and their encoded variants split arbitrarily across chunk
 * boundaries are never emitted in plaintext, while avoiding re-redaction of already
 * emitted `[REDACTED]` markers.
 */
export class StreamSecretRedactor {
  private readonly patternsByFirstChar = new Map<number, string[]>()
  private readonly maxPatternLength: number
  private readonly patternCount: number
  private tail = ''
  private redactedCount = 0

  constructor(secrets: readonly string[]) {
    const patterns = buildSecretRedactionPatterns(secrets)
    this.patternCount = patterns.length
    this.maxPatternLength = patterns.reduce((max, pattern) => Math.max(max, pattern.length), 0)

    for (const pattern of patterns) {
      const code = pattern.charCodeAt(0)
      let bucket = this.patternsByFirstChar.get(code)
      if (!bucket) {
        bucket = []
        this.patternsByFirstChar.set(code, bucket)
      }
      // Patterns are already sorted descending by length so longest matches win first.
      bucket.push(pattern)
    }
  }

  getMaxPatternLength(): number {
    return this.maxPatternLength
  }

  getRedactedCount(): number {
    return this.redactedCount
  }

  getTailLength(): number {
    return this.tail.length
  }

  private matchAt(buffer: string, index: number): number {
    const candidates = this.patternsByFirstChar.get(buffer.charCodeAt(index))
    if (!candidates) return 0
    for (const pattern of candidates) {
      if (buffer.startsWith(pattern, index)) {
        return pattern.length
      }
    }
    return 0
  }

  write(chunk: string): string {
    if (!chunk) return ''
    if (this.patternCount === 0) return chunk

    const combined = this.tail + chunk
    const totalLength = combined.length
    const holdback = this.maxPatternLength - 1
    let output = ''
    let index = 0

    while (index < totalLength) {
      const matchLength = this.matchAt(combined, index)
      if (matchLength > 0) {
        output += VAULT_REDACTED_PLACEHOLDER
        this.redactedCount += 1
        index += matchLength
        continue
      }

      if (totalLength - index <= holdback) {
        this.tail = combined.slice(index)
        return output
      }

      output += combined[index]
      index += 1
    }

    this.tail = ''
    return output
  }

  flush(): string {
    if (!this.tail) return ''
    if (this.patternCount === 0) {
      const rest = this.tail
      this.tail = ''
      return rest
    }

    const remaining = this.tail
    this.tail = ''
    let output = ''
    let index = 0

    while (index < remaining.length) {
      const matchLength = this.matchAt(remaining, index)
      if (matchLength > 0) {
        output += VAULT_REDACTED_PLACEHOLDER
        this.redactedCount += 1
        index += matchLength
        continue
      }
      output += remaining[index]
      index += 1
    }

    return output
  }
}

function truncateUtf8Safe(input: string, remainingBytes: number): string {
  if (remainingBytes <= 0 || !input) return ''
  if (Buffer.byteLength(input, 'utf8') <= remainingBytes) return input

  let bytes = 0
  let cutIndex = 0
  for (let index = 0; index < input.length; ) {
    const codePoint = input.codePointAt(index)!
    const step = codePoint > 0xffff ? 2 : 1
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes + charBytes > remainingBytes) break
    bytes += charBytes
    index += step
    cutIndex = index
  }
  return input.slice(0, cutIndex)
}

/**
 * Enforces contract §6.2.3: ALWAYS redact via `StreamSecretRedactor` FIRST,
 * then apply the 64 KiB UTF-8 byte ceiling so a partial secret can never be
 * sliced at the truncation boundary and escape redaction.
 */
export class BoundedRedactingCollector {
  private readonly redactor: StreamSecretRedactor
  private readonly maxBytes: number
  private readonly chunks: string[] = []
  private byteCount = 0
  private truncated = false

  constructor(secrets: readonly string[], maxBytes = VAULT_OUTPUT_MAX_BYTES) {
    this.redactor = new StreamSecretRedactor(secrets)
    this.maxBytes = Math.max(0, Math.floor(maxBytes))
  }

  private appendRedacted(text: string): void {
    if (!text) return
    if (this.truncated) return

    const chunkBytes = Buffer.byteLength(text, 'utf8')
    if (this.byteCount + chunkBytes <= this.maxBytes) {
      this.chunks.push(text)
      this.byteCount += chunkBytes
      return
    }

    const remaining = this.maxBytes - this.byteCount
    if (remaining > 0) {
      const head = truncateUtf8Safe(text, remaining)
      if (head) {
        this.chunks.push(head)
        this.byteCount += Buffer.byteLength(head, 'utf8')
      }
    }
    this.truncated = true
  }

  write(chunk: string): void {
    const redacted = this.redactor.write(chunk)
    this.appendRedacted(redacted)
  }

  finish(): { text: string; redactedCount: number; truncated: boolean } {
    const tail = this.redactor.flush()
    this.appendRedacted(tail)
    return {
      text: this.chunks.join(''),
      redactedCount: this.redactor.getRedactedCount(),
      truncated: this.truncated
    }
  }
}
