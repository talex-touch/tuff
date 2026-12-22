/**
 * O(N) streaming redaction, 50ms phase-aware delta coalescing, and content-addressed
 * >64 KiB settled UI payload offloading (`L049`).
 *
 * Eliminates the O(N^2) re-scan overhead of re-redacting the full accumulated tool
 * log on every `tool-input-delta` chunk while guaranteeing zero credential leakage
 * across arbitrary chunk boundaries and zero SQLite bloat for large settled UI specs.
 */

import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StreamSecretRedactor, VAULT_REDACTED_PLACEHOLDER } from '../../secret-vault/redactor'

export const UI_STREAM_DEFAULT_MAX_BYTES = 512 * 1024
export const UI_STREAM_DEFAULT_OVERLAP_CHARS = 128
export const UI_STREAM_MAX_PEM_HOLDBACK_CHARS = 4096
export const UI_DELTA_COALESCE_DEFAULT_MS = 50
export const UI_PAYLOAD_OFFLOAD_THRESHOLD_BYTES = 64 * 1024
export const UI_PAYLOAD_OFFLOAD_DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024
export const UI_PAYLOAD_OFFLOAD_DEFAULT_MAX_ENTRIES = 256

interface InlineRedactionRule {
  readonly regex: RegExp
  readonly keepPrefixGroup?: boolean
}

const STREAM_INLINE_REDACTORS: readonly InlineRedactionRule[] = [
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
  },
  { regex: /\b(?:sk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g },
  { regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g },
  { regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { regex: /\btuff_orch_[0-9a-f]{32,}\b/gi },
  {
    regex: /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{20,})\b/gi,
    keepPrefixGroup: true
  },
  {
    regex:
      /\b((?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|password|passwd)\s*[:=]\s*["']?)([^\s"',;}{]{12,})(["']?)/gi,
    keepPrefixGroup: true
  }
]

const PEM_HEADER_MARKER = '-----BEGIN '

function sliceUtf8Safe(
  input: string,
  maxBytes: number
): { text: string; bytes: number; truncated: boolean } {
  if (maxBytes <= 0 || !input) {
    return { text: '', bytes: 0, truncated: input.length > 0 }
  }
  const totalBytes = Buffer.byteLength(input, 'utf8')
  if (totalBytes <= maxBytes) {
    return { text: input, bytes: totalBytes, truncated: false }
  }

  let bytes = 0
  let cutIndex = 0
  for (let i = 0; i < input.length; ) {
    const codePoint = input.codePointAt(i)!
    const step = codePoint > 0xffff ? 2 : 1
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (bytes + charBytes > maxBytes) break
    bytes += charBytes
    i += step
    cutIndex = i
  }
  return { text: input.slice(0, cutIndex), bytes, truncated: true }
}

function redactInlineWindow(windowText: string): { text: string; replacements: number } {
  let current = windowText
  let replacements = 0

  for (const rule of STREAM_INLINE_REDACTORS) {
    rule.regex.lastIndex = 0
    current = current.replace(rule.regex, (...args: unknown[]) => {
      const fullMatch = String(args[0] ?? '')
      if (fullMatch.includes(VAULT_REDACTED_PLACEHOLDER)) {
        return fullMatch
      }
      replacements += 1
      if (rule.keepPrefixGroup) {
        const prefix = String(args[1] ?? '')
        const suffix = typeof args[3] === 'string' ? args[3] : ''
        return `${prefix}${VAULT_REDACTED_PLACEHOLDER}${suffix}`
      }
      return VAULT_REDACTED_PLACEHOLDER
    })
  }

  return { text: current, replacements }
}

export interface IncrementalUiStreamRedactorOptions {
  dynamicSecrets?: readonly string[]
  maxUtf8Bytes?: number
  overlapChars?: number
}

export interface StreamRedactorStats {
  utf8Bytes: number
  redactedCount: number
  truncated: boolean
  flushed: boolean
}

/**
 * Stateful O(N) streaming redactor combining `StreamSecretRedactor` (for dynamic runtime/vault
 * secrets + encoded variants) with a bounded sliding-window inline credential detector and
 * incremental UTF-8 byte counter.
 *
 * Never re-scans previously emitted output, keeping 512 KiB / 4096-chunk streaming strictly linear.
 */
export class IncrementalUiStreamRedactor {
  private readonly dynamicRedactor: StreamSecretRedactor
  private readonly maxUtf8Bytes: number
  private readonly overlapChars: number
  private readonly emittedChunks: string[] = []
  private pendingTail = ''
  private utf8Bytes = 0
  private inlineRedactedCount = 0
  private truncated = false
  private flushed = false

  constructor(options: IncrementalUiStreamRedactorOptions = {}) {
    this.dynamicRedactor = new StreamSecretRedactor(options.dynamicSecrets ?? [])
    this.maxUtf8Bytes = Math.max(1, Math.floor(options.maxUtf8Bytes ?? UI_STREAM_DEFAULT_MAX_BYTES))
    this.overlapChars = Math.max(
      64,
      Math.floor(options.overlapChars ?? UI_STREAM_DEFAULT_OVERLAP_CHARS)
    )
  }

  write(chunk: string): string {
    if (!chunk || this.flushed) return ''
    if (this.truncated) return ''

    const afterDynamic = this.dynamicRedactor.write(chunk)
    if (!afterDynamic) return ''

    const combined = this.pendingTail + afterDynamic
    const { text: scrubbed, replacements } = redactInlineWindow(combined)
    this.inlineRedactedCount += replacements

    // Hold back a bounded tail so inline secrets split across chunk boundaries are caught.
    let holdback = this.overlapChars
    const pemStart = scrubbed.lastIndexOf(PEM_HEADER_MARKER)
    if (pemStart >= 0 && !scrubbed.slice(pemStart).includes('-----END ')) {
      const pemSpan = scrubbed.length - pemStart
      if (pemSpan <= UI_STREAM_MAX_PEM_HOLDBACK_CHARS) {
        holdback = Math.max(holdback, pemSpan)
      }
    }

    if (scrubbed.length <= holdback) {
      this.pendingTail = scrubbed
      return ''
    }

    let splitAt = scrubbed.length - holdback
    // Never split a UTF-16 surrogate pair across pendingTail and emitted text.
    if (splitAt > 0 && splitAt < scrubbed.length) {
      const code = scrubbed.charCodeAt(splitAt)
      const prev = scrubbed.charCodeAt(splitAt - 1)
      if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
        splitAt -= 1
      }
    }

    const ready = scrubbed.slice(0, splitAt)
    this.pendingTail = scrubbed.slice(splitAt)
    return this.commitEmitted(ready)
  }

  flush(): string {
    if (this.flushed) return ''
    this.flushed = true

    const dynamicTail = this.dynamicRedactor.flush()
    const combined = this.pendingTail + dynamicTail
    this.pendingTail = ''
    if (!combined || this.truncated) return ''

    const { text: scrubbed, replacements } = redactInlineWindow(combined)
    this.inlineRedactedCount += replacements
    return this.commitEmitted(scrubbed)
  }

  getAccumulatedText(): string {
    return this.emittedChunks.join('')
  }

  getStats(): StreamRedactorStats {
    return {
      utf8Bytes: this.utf8Bytes,
      redactedCount: this.dynamicRedactor.getRedactedCount() + this.inlineRedactedCount,
      truncated: this.truncated,
      flushed: this.flushed
    }
  }

  private commitEmitted(text: string): string {
    if (!text || this.truncated) return ''
    const remaining = this.maxUtf8Bytes - this.utf8Bytes
    if (remaining <= 0) {
      this.truncated = true
      return ''
    }

    const sliced = sliceUtf8Safe(text, remaining)
    if (sliced.text) {
      this.emittedChunks.push(sliced.text)
      this.utf8Bytes += sliced.bytes
    }
    if (sliced.truncated) {
      this.truncated = true
    }
    return sliced.text
  }
}

export type DeltaPhaseBoundary = 'cssComplete' | 'htmlComplete' | 'jsComplete' | 'complete'

export interface DeltaBatchFlushEvent {
  delta: string
  chunkCount: number
  reason: 'interval' | DeltaPhaseBoundary | 'manual'
  flushedAt: number
}

export interface DeltaBatchCoalescerTimers {
  setTimeout: (callback: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>
  clearTimeout: (handle: ReturnType<typeof globalThis.setTimeout>) => void
}

export interface DeltaBatchCoalescerOptions {
  flushIntervalMs?: number
  onFlush: (event: DeltaBatchFlushEvent) => void
  timers?: DeltaBatchCoalescerTimers
  now?: () => number
}

const defaultCoalescerTimers: DeltaBatchCoalescerTimers = {
  setTimeout: (cb, ms) => {
    const handle = globalThis.setTimeout(cb, ms)
    handle.unref?.()
    return handle
  },
  clearTimeout: (handle) => globalThis.clearTimeout(handle)
}

/**
 * 50ms streaming delta batch coalescer with immediate flush on phase boundaries
 * (`cssComplete`, `htmlComplete`, `jsComplete`, `complete`) and zero idle timers when empty.
 */
export class DeltaBatchCoalescer {
  private readonly flushIntervalMs: number
  private readonly onFlush: (event: DeltaBatchFlushEvent) => void
  private readonly timers: DeltaBatchCoalescerTimers
  private readonly now: () => number
  private readonly buffer: string[] = []
  private timer: ReturnType<typeof globalThis.setTimeout> | null = null
  private disposed = false
  private totalFlushes = 0
  private totalChunksCoalesced = 0

  constructor(options: DeltaBatchCoalescerOptions) {
    this.flushIntervalMs = Math.max(
      1,
      Math.floor(options.flushIntervalMs ?? UI_DELTA_COALESCE_DEFAULT_MS)
    )
    this.onFlush = options.onFlush
    this.timers = options.timers ?? defaultCoalescerTimers
    this.now = options.now ?? (() => Date.now())
  }

  push(delta: string, options?: { phaseBoundary?: DeltaPhaseBoundary }): void {
    if (this.disposed) return
    if (delta) {
      this.buffer.push(delta)
      this.totalChunksCoalesced += 1
    }

    if (options?.phaseBoundary) {
      this.flushNow(options.phaseBoundary)
      return
    }

    if (this.buffer.length > 0 && this.timer === null) {
      this.timer = this.timers.setTimeout(() => {
        this.timer = null
        this.flushNow('interval')
      }, this.flushIntervalMs)
    }
  }

  flushNow(reason: DeltaBatchFlushEvent['reason'] = 'manual'): boolean {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer)
      this.timer = null
    }
    if (this.buffer.length === 0) return false

    const chunkCount = this.buffer.length
    const delta = this.buffer.join('')
    this.buffer.length = 0
    this.totalFlushes += 1
    this.onFlush({
      delta,
      chunkCount,
      reason,
      flushedAt: this.now()
    })
    return true
  }

  hasPendingTimer(): boolean {
    return this.timer !== null
  }

  getMetrics(): { totalFlushes: number; totalChunksCoalesced: number; pendingChunks: number } {
    return {
      totalFlushes: this.totalFlushes,
      totalChunksCoalesced: this.totalChunksCoalesced,
      pendingChunks: this.buffer.length
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer)
      this.timer = null
    }
    this.buffer.length = 0
  }
}

export interface OffloadedUiPayloadRef {
  offloaded: true
  digest: string
  bytes: number
  title: string
}

export interface InlineUiPayloadRef {
  offloaded: false
  payload: string
  bytes: number
  title: string
}

export type UiPayloadStorageRef = OffloadedUiPayloadRef | InlineUiPayloadRef

export interface UiPayloadBlobBackend {
  write: (digest: string, payload: Buffer) => Promise<void>
  read: (digest: string) => Promise<Buffer | null>
  remove: (digest: string) => Promise<void>
}

export function createMemoryUiPayloadBlobBackend(): UiPayloadBlobBackend {
  const store = new Map<string, Buffer>()
  return {
    async write(digest, payload) {
      store.set(digest, Buffer.from(payload))
    },
    async read(digest) {
      const hit = store.get(digest)
      return hit ? Buffer.from(hit) : null
    },
    async remove(digest) {
      store.delete(digest)
    }
  }
}

export function createDiskUiPayloadBlobBackend(rootDir: string): UiPayloadBlobBackend {
  const ensureDir = async (): Promise<void> => {
    await mkdir(rootDir, { recursive: true })
  }
  const pathFor = (digest: string): string => {
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error('UI_PAYLOAD_INVALID_DIGEST')
    }
    return join(rootDir, `${digest}.blob`)
  }
  return {
    async write(digest, payload) {
      await ensureDir()
      const finalPath = pathFor(digest)
      const tempPath = `${finalPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
      await writeFile(tempPath, payload)
      await rename(tempPath, finalPath)
    },
    async read(digest) {
      try {
        return await readFile(pathFor(digest))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT') return null
        throw error
      }
    },
    async remove(digest) {
      try {
        await unlink(pathFor(digest))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code !== 'ENOENT') throw error
      }
    }
  }
}

interface OffloadIndexEntry {
  digest: string
  bytes: number
  title: string
  lastAccessedAt: number
}

export interface UiPayloadOffloadStoreOptions {
  backend?: UiPayloadBlobBackend
  rootDir?: string
  thresholdBytes?: number
  maxTotalBytes?: number
  maxEntries?: number
  now?: () => number
}

/**
 * Content-addressed SHA-256 local blob store for offloading settled UI payloads > 64 KiB
 * out of inline SQLite message rows, with on-demand hydration and strict LRU eviction.
 */
export class UiPayloadOffloadStore {
  private readonly backend: UiPayloadBlobBackend
  private readonly thresholdBytes: number
  private readonly maxTotalBytes: number
  private readonly maxEntries: number
  private readonly now: () => number
  // Insertion-ordered Map preserves LRU recency (oldest first, most-recent last).
  private readonly index = new Map<string, OffloadIndexEntry>()
  private totalBytes = 0
  private evictions = 0

  constructor(options: UiPayloadOffloadStoreOptions = {}) {
    this.backend =
      options.backend ??
      (options.rootDir
        ? createDiskUiPayloadBlobBackend(options.rootDir)
        : createMemoryUiPayloadBlobBackend())
    this.thresholdBytes = Math.max(
      1,
      Math.floor(options.thresholdBytes ?? UI_PAYLOAD_OFFLOAD_THRESHOLD_BYTES)
    )
    this.maxTotalBytes = Math.max(
      this.thresholdBytes,
      Math.floor(options.maxTotalBytes ?? UI_PAYLOAD_OFFLOAD_DEFAULT_MAX_TOTAL_BYTES)
    )
    this.maxEntries = Math.max(
      1,
      Math.floor(options.maxEntries ?? UI_PAYLOAD_OFFLOAD_DEFAULT_MAX_ENTRIES)
    )
    this.now = options.now ?? (() => Date.now())
  }

  async store(payload: string, title = 'Interactive UI'): Promise<UiPayloadStorageRef> {
    const buffer = Buffer.from(payload, 'utf8')
    const bytes = buffer.byteLength
    const cleanTitle = title.trim().slice(0, 200) || 'Interactive UI'

    if (bytes <= this.thresholdBytes) {
      return {
        offloaded: false,
        payload,
        bytes,
        title: cleanTitle
      }
    }

    const digest = createHash('sha256').update(buffer).digest('hex')
    const existing = this.index.get(digest)
    if (existing) {
      this.touch(existing)
      return {
        offloaded: true,
        digest,
        bytes: existing.bytes,
        title: cleanTitle
      }
    }

    await this.backend.write(digest, buffer)
    const entry: OffloadIndexEntry = {
      digest,
      bytes,
      title: cleanTitle,
      lastAccessedAt: this.now()
    }
    this.index.set(digest, entry)
    this.totalBytes += bytes

    await this.evictIfNeeded(digest)

    return {
      offloaded: true,
      digest,
      bytes,
      title: cleanTitle
    }
  }

  async hydrate(digest: string): Promise<string | null> {
    if (!/^[0-9a-f]{64}$/.test(digest)) return null
    const raw = await this.backend.read(digest)
    if (!raw) {
      const stale = this.index.get(digest)
      if (stale) {
        this.index.delete(digest)
        this.totalBytes = Math.max(0, this.totalBytes - stale.bytes)
      }
      return null
    }
    const existing = this.index.get(digest)
    if (existing) {
      this.touch(existing)
    }
    return raw.toString('utf8')
  }

  has(digest: string): boolean {
    return this.index.has(digest)
  }

  async delete(digest: string): Promise<boolean> {
    const existing = this.index.get(digest)
    if (!existing) return false
    this.index.delete(digest)
    this.totalBytes = Math.max(0, this.totalBytes - existing.bytes)
    await this.backend.remove(digest)
    return true
  }

  getStats(): { entries: number; totalBytes: number; evictions: number } {
    return {
      entries: this.index.size,
      totalBytes: this.totalBytes,
      evictions: this.evictions
    }
  }

  private touch(entry: OffloadIndexEntry): void {
    entry.lastAccessedAt = this.now()
    this.index.delete(entry.digest)
    this.index.set(entry.digest, entry)
  }

  private async evictIfNeeded(protectedDigest: string): Promise<void> {
    while (this.index.size > this.maxEntries || this.totalBytes > this.maxTotalBytes) {
      let victimKey: string | null = null
      for (const key of this.index.keys()) {
        if (key !== protectedDigest || this.index.size === 1) {
          victimKey = key
          break
        }
      }
      if (!victimKey || victimKey === protectedDigest) break
      const victim = this.index.get(victimKey)
      this.index.delete(victimKey)
      if (victim) {
        this.totalBytes = Math.max(0, this.totalBytes - victim.bytes)
      }
      this.evictions += 1
      await this.backend.remove(victimKey)
    }
  }
}
