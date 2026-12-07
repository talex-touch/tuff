import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_CALC_HISTORY_CAPACITY = 200
const MAX_HISTORY_FILE_BYTES = 1024 * 1024
const SCHEMA_VERSION = 1

export interface CalculationHistoryEntry {
  id: string
  expression: string
  result: string
  abilityId: string
  title: string
  subtitle?: string
  primaryUnit?: string
  secondaryLabel?: string
  secondaryValue?: string
  accentColor?: string
  timestamp: number
}

export interface CalculationHistoryRecordInput {
  expression: string
  result: string
  abilityId: string
  title?: string
  subtitle?: string
  primaryUnit?: string
  secondaryLabel?: string
  secondaryValue?: string
  accentColor?: string
  timestamp?: number
}

interface PersistedHistoryFile {
  schemaVersion: number
  entries: CalculationHistoryEntry[]
}

export interface CalculationHistoryStoreOptions {
  /** Absolute path to the JSON file; omit for in-memory only (or lazy app userData resolution). */
  storagePath?: string | (() => string | null)
  maxEntries?: number
  now?: () => number
}

const NUMERIC_LITERAL_PATTERN = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeOptionalString(value: unknown, maxLength = 256): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : undefined
}

function parseEntry(raw: unknown): CalculationHistoryEntry | null {
  if (!isRecord(raw)) return null
  const id = sanitizeOptionalString(raw.id, 64)
  const expression = sanitizeOptionalString(raw.expression, 512)
  const result = sanitizeOptionalString(raw.result, 512)
  const abilityId = sanitizeOptionalString(raw.abilityId, 128)
  const title = sanitizeOptionalString(raw.title, 512) ?? expression
  const timestamp =
    typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) && raw.timestamp > 0
      ? Math.trunc(raw.timestamp)
      : null

  if (!id || !expression || !result || !abilityId || !title || timestamp === null) {
    return null
  }

  return {
    id,
    expression,
    result,
    abilityId,
    title,
    subtitle: sanitizeOptionalString(raw.subtitle, 128),
    primaryUnit: sanitizeOptionalString(raw.primaryUnit, 32),
    secondaryLabel: sanitizeOptionalString(raw.secondaryLabel, 64),
    secondaryValue: sanitizeOptionalString(raw.secondaryValue, 256),
    accentColor: sanitizeOptionalString(raw.accentColor, 32),
    timestamp
  }
}

export function extractNumericAnswer(result: string): string | null {
  const cleaned = result.trim().replace(/,/g, '')
  if (!cleaned) return null
  if (NUMERIC_LITERAL_PATTERN.test(cleaned)) {
    return cleaned
  }
  return null
}

/**
 * Bounded persistent ring buffer for CoreBox inline calculations and conversions.
 *
 * Lazy-loads from disk on first access, writes atomically via sibling temp file + rename,
 * and never throws on corrupt or missing storage files.
 */
export class CalculationHistoryStore {
  private readonly maxEntries: number
  private readonly now: () => number
  private readonly resolvePath: () => string | null
  private entries: CalculationHistoryEntry[] = []
  private loaded = false

  constructor(options: CalculationHistoryStoreOptions = {}) {
    this.maxEntries = Math.max(
      1,
      Math.min(1000, Math.trunc(options.maxEntries ?? DEFAULT_CALC_HISTORY_CAPACITY))
    )
    this.now = options.now ?? (() => Date.now())
    if (typeof options.storagePath === 'function') {
      this.resolvePath = options.storagePath
    } else if (typeof options.storagePath === 'string' && options.storagePath.trim()) {
      const fixedPath = options.storagePath.trim()
      this.resolvePath = () => fixedPath
    } else {
      this.resolvePath = () => null
    }
  }

  public list(limit?: number): CalculationHistoryEntry[] {
    this.ensureLoaded()
    if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
      return this.entries.slice(0, Math.trunc(limit))
    }
    return [...this.entries]
  }

  public search(filter: string, limit = 20): CalculationHistoryEntry[] {
    this.ensureLoaded()
    const normalized = filter.trim().toLowerCase()
    const capped = Math.max(1, Math.min(this.maxEntries, Math.trunc(limit)))
    if (!normalized) {
      return this.entries.slice(0, capped)
    }

    const terms = normalized.split(/\s+/).filter(Boolean)
    const matched: CalculationHistoryEntry[] = []
    for (const entry of this.entries) {
      const haystack =
        `${entry.expression} ${entry.result} ${entry.title} ${entry.subtitle ?? ''} ${entry.primaryUnit ?? ''}`.toLowerCase()
      if (terms.every((term) => haystack.includes(term))) {
        matched.push(entry)
        if (matched.length >= capped) break
      }
    }
    return matched
  }

  public getLatest(): CalculationHistoryEntry | null {
    this.ensureLoaded()
    return this.entries[0] ?? null
  }

  public getLatestNumericValue(indexFromLatest = 0): string | null {
    this.ensureLoaded()
    if (indexFromLatest < 0) return null
    let numericCount = 0
    for (const entry of this.entries) {
      const numeric = extractNumericAnswer(entry.result)
      if (numeric !== null) {
        if (numericCount === indexFromLatest) return numeric
        numericCount += 1
      }
    }
    return null
  }

  /**
   * Resolves `ans`, `last`, and `$1`..`$9` references to previously computed numeric answers.
   * Substitutes only validated finite decimal literals wrapped in parentheses to preserve
   * precedence (e.g. `-5` becomes `(-5)`) and maintain strict SafeMathParser safety.
   */
  public resolveRecallReferences(expression: string): {
    resolved: string
    substituted: boolean
  } {
    const trimmed = expression.trim()
    if (!trimmed) return { resolved: expression, substituted: false }
    if (!/\b(?:ans|last)\b|\$[1-9]\b/i.test(trimmed)) {
      return { resolved: expression, substituted: false }
    }

    this.ensureLoaded()
    let substituted = false

    const resolved = trimmed.replace(/\b(ans|last)\b|\$([1-9])\b/gi, (match, word, slot) => {
      const index = word ? 0 : Number.parseInt(slot, 10) - 1
      const answer = this.getLatestNumericValue(index)
      if (answer === null) return match
      substituted = true
      return answer.startsWith('-') ? `(${answer})` : answer
    })

    return { resolved, substituted }
  }

  public record(input: CalculationHistoryRecordInput): CalculationHistoryEntry | null {
    this.ensureLoaded()
    const expression = input.expression.trim()
    const result = input.result.trim()
    const abilityId = input.abilityId.trim()
    if (!expression || !result || !abilityId) return null

    const timestamp = input.timestamp ?? this.now()
    const dedupeKey = `${abilityId}\0${expression}\0${result}`
    const existingIndex = this.entries.findIndex(
      (entry) => `${entry.abilityId}\0${entry.expression}\0${entry.result}` === dedupeKey
    )

    const id =
      existingIndex >= 0
        ? this.entries[existingIndex].id
        : `calc-${crypto.createHash('sha1').update(`${dedupeKey}:${timestamp}`).digest('hex').slice(0, 12)}`

    const nextEntry: CalculationHistoryEntry = {
      id,
      expression: expression.slice(0, 512),
      result: result.slice(0, 512),
      abilityId: abilityId.slice(0, 128),
      title: (input.title?.trim() || expression).slice(0, 512),
      ...(input.subtitle ? { subtitle: input.subtitle.trim().slice(0, 128) } : {}),
      ...(input.primaryUnit ? { primaryUnit: input.primaryUnit.trim().slice(0, 32) } : {}),
      ...(input.secondaryLabel ? { secondaryLabel: input.secondaryLabel.trim().slice(0, 64) } : {}),
      ...(input.secondaryValue
        ? { secondaryValue: input.secondaryValue.trim().slice(0, 256) }
        : {}),
      ...(input.accentColor ? { accentColor: input.accentColor.trim().slice(0, 32) } : {}),
      timestamp
    }

    if (existingIndex >= 0) {
      this.entries.splice(existingIndex, 1)
    }
    this.entries.unshift(nextEntry)
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries
    }

    this.persist()
    return nextEntry
  }

  public removeById(id: string): boolean {
    this.ensureLoaded()
    const before = this.entries.length
    this.entries = this.entries.filter((entry) => entry.id !== id)
    if (this.entries.length === before) return false
    this.persist()
    return true
  }

  public clear(): void {
    this.ensureLoaded()
    this.entries = []
    this.persist()
  }

  public size(): number {
    this.ensureLoaded()
    return this.entries.length
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true

    const filePath = this.resolvePath()
    if (!filePath) return

    try {
      if (!fs.existsSync(filePath)) return
      const stat = fs.lstatSync(filePath)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_HISTORY_FILE_BYTES) return
      const raw = fs.readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return

      const loaded: CalculationHistoryEntry[] = []
      for (const candidate of parsed.entries) {
        const entry = parseEntry(candidate)
        if (entry) loaded.push(entry)
        if (loaded.length >= this.maxEntries) break
      }
      this.entries = loaded
    } catch {
      this.entries = []
    }
  }

  private persist(): void {
    const filePath = this.resolvePath()
    if (!filePath) return

    try {
      const dir = path.dirname(filePath)
      fs.mkdirSync(dir, { recursive: true })
      const payload: PersistedHistoryFile = {
        schemaVersion: SCHEMA_VERSION,
        entries: this.entries
      }
      const tempPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
      fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8')
      fs.renameSync(tempPath, filePath)
    } catch {
      // Persistence failure should never break live CoreBox calculations.
    }
  }
}
