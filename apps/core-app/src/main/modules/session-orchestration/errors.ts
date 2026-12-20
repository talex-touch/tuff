import { Buffer } from 'node:buffer'
import {
  SessionOrchestrationErrorCode,
  type OrchestrationOutputValidationIssue,
  type SessionOrchestrationErrorCodeValue,
  type SessionPermissionLevel
} from '@talex-touch/utils/types/session-orchestration'
import { StreamSecretRedactor, VAULT_REDACTED_PLACEHOLDER } from '../secret-vault/redactor'

export type SessionOrchestrationRuntimeErrorCode =
  | SessionOrchestrationErrorCodeValue
  | 'INVALID_TASK_TRANSITION'
  | 'TASK_CYCLE_DETECTED'
  | 'HOST_ONLY_CAPABILITY'

export class SessionOrchestrationError extends Error {
  readonly code: SessionOrchestrationRuntimeErrorCode
  readonly details?: Record<string, unknown>

  constructor(
    code: SessionOrchestrationRuntimeErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    const formatted = message.includes(code) ? message : `${code}: ${message}`
    super(formatted)
    this.name = 'SessionOrchestrationError'
    this.code = code
    if (details !== undefined) {
      this.details = details
    }
  }
}

export function isSessionOrchestrationError(error: unknown): error is SessionOrchestrationError {
  return error instanceof SessionOrchestrationError
}

export interface OrchestrationClock {
  now: () => number
}

export const systemOrchestrationClock: OrchestrationClock = {
  now: () => Date.now()
}

/**
 * Authoritative caller identity for control-plane invocations.
 *
 * - `human`: verified CoreApp Host UI IPC call (after `assertHostOwned`).
 * - `session`: verified per-session in-memory Orchestrator MCP token context
 *   (derived strictly from server-side token registry, never from tool args).
 * - `system`: internal control-plane continuation (e.g. DAG wakeup).
 */
export interface OrchestrationCallerContext {
  kind: 'human' | 'session' | 'system'
  sessionId?: string
  runId?: string
  runGroupId?: string
  environmentId?: string
  permissionCeiling: SessionPermissionLevel
  hopDepth: number
}

export function createHostHumanCaller(
  overrides: Partial<Omit<OrchestrationCallerContext, 'kind'>> = {}
): OrchestrationCallerContext {
  return {
    kind: 'human',
    permissionCeiling: overrides.permissionCeiling ?? 'full',
    hopDepth: overrides.hopDepth ?? 0,
    ...(overrides.sessionId ? { sessionId: overrides.sessionId } : {}),
    ...(overrides.runId ? { runId: overrides.runId } : {}),
    ...(overrides.runGroupId ? { runGroupId: overrides.runGroupId } : {}),
    ...(overrides.environmentId ? { environmentId: overrides.environmentId } : {})
  }
}

export interface RedactTextResult {
  text: string
  redacted: boolean
  redactedCount: number
}

/**
 * Patterns detecting inline secrets/tokens in arbitrary orchestration text so they are fed into
 * `StreamSecretRedactor` alongside any dynamically provided runtime secrets (e.g. active session
 * bearer tokens or vault secrets). Capturing group 1 (when present) isolates only the secret value
 * so labels like `Authorization: Bearer [REDACTED]` remain readable.
 */
const INLINE_SECRET_DETECTORS: readonly RegExp[] = [
  // PEM private key blocks (redact full block)
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // Common provider API keys & tokens
  /\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(xox[baprs]-[A-Za-z0-9-]{16,})\b/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /\b(AIza[0-9A-Za-z_-]{30,})\b/g,
  // Bearer tokens in headers/logs (capture token part only)
  /\bBearer\s+([A-Za-z0-9._~+/=-]{20,})\b/gi,
  // Scoped ephemeral orchestration session tokens (even without Bearer prefix)
  /\b(tuff_orch_[0-9a-f]{32,})\b/gi,
  // Explicit key=value / key: value credential assignments (capture value part only)
  /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|password|passwd)\s*[:=]\s*["']?([^\s"',;}{]{12,})["']?/gi
]

const INLINE_REDACTION_CHUNK_CHARS = 16 * 1024

function extractInlineSecretCandidates(text: string): string[] {
  const found = new Set<string>()
  for (const regex of INLINE_SECRET_DETECTORS) {
    regex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(text)) !== null) {
      const candidate = (match[1] ?? match[0] ?? '').trim()
      if (candidate.length >= 4 && candidate !== VAULT_REDACTED_PLACEHOLDER) {
        found.add(candidate)
      }
      if (match.index === regex.lastIndex) {
        regex.lastIndex += 1
      }
    }
  }
  return Array.from(found)
}

/**
 * Redacts text using CoreApp's sliding-window `StreamSecretRedactor` (covering raw, trimmed,
 * Base64/Base64URL, URL-encoded, and JSON-escaped variants) over both dynamically supplied
 * runtime secrets and inline detected credential literals.
 */
export function redactOrchestrationText(
  text: string,
  dynamicSecrets: readonly string[] = []
): RedactTextResult {
  if (!text) {
    return { text: '', redacted: false, redactedCount: 0 }
  }

  const inlineSecrets = extractInlineSecretCandidates(text)
  const combinedSecrets =
    dynamicSecrets.length > 0 ? [...dynamicSecrets, ...inlineSecrets] : inlineSecrets

  if (combinedSecrets.length === 0) {
    return { text, redacted: false, redactedCount: 0 }
  }

  const redactor = new StreamSecretRedactor(combinedSecrets)
  const parts: string[] = []
  for (let offset = 0; offset < text.length; offset += INLINE_REDACTION_CHUNK_CHARS) {
    parts.push(redactor.write(text.slice(offset, offset + INLINE_REDACTION_CHUNK_CHARS)))
  }
  parts.push(redactor.flush())

  const redactedCount = redactor.getRedactedCount()
  return {
    text: parts.join(''),
    redacted: redactedCount > 0,
    redactedCount
  }
}

/**
 * Recursively redacts all string leaves inside an arbitrary JSON-compatible value
 * before persisting into `orchestration_inbox_items.payload_json` or board records.
 */
export function redactOrchestrationValue<T>(
  value: T,
  dynamicSecrets: readonly string[] = []
): { value: T; redacted: boolean } {
  let anyRedacted = false

  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const result = redactOrchestrationText(node, dynamicSecrets)
      if (result.redacted) anyRedacted = true
      return result.text
    }
    if (Array.isArray(node)) {
      return node.map((entry) => walk(entry))
    }
    if (node && typeof node === 'object') {
      const next: Record<string, unknown> = {}
      for (const [key, entry] of Object.entries(node as Record<string, unknown>)) {
        next[key] = walk(entry)
      }
      return next
    }
    return node
  }

  return {
    value: walk(value) as T,
    redacted: anyRedacted
  }
}

/**
 * Bounded UTF-16 slice obeying BOTH a UTF-16 character limit and a UTF-8 byte ceiling
 * without splitting surrogate pairs.
 */
export function sliceBoundedUtf16(
  fullText: string,
  rawOffset: number | undefined,
  maxChars: number,
  maxBytes: number
): {
  content: string
  offset: number
  nextOffset: number | null
  totalChars: number
  truncated: boolean
} {
  const totalChars = fullText.length
  const safeOffset =
    typeof rawOffset === 'number' && Number.isFinite(rawOffset)
      ? Math.max(0, Math.min(totalChars, Math.floor(rawOffset)))
      : 0

  // Avoid landing in the middle of a surrogate pair when offset points at a low surrogate.
  let start = safeOffset
  if (start > 0 && start < totalChars) {
    const code = fullText.charCodeAt(start)
    const prev = fullText.charCodeAt(start - 1)
    if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      start -= 1
    }
  }

  const charLimit = Math.max(1, Math.floor(maxChars))
  const byteLimit = Math.max(4, Math.floor(maxBytes))
  const hardCharEnd = Math.min(totalChars, start + charLimit)

  let end = start
  let utf8Bytes = 0

  while (end < hardCharEnd) {
    const codePoint = fullText.codePointAt(end)!
    const step = codePoint > 0xffff ? 2 : 1
    if (end + step > hardCharEnd) {
      break
    }
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
    if (utf8Bytes + charBytes > byteLimit) {
      break
    }
    utf8Bytes += charBytes
    end += step
  }

  // Ensure forward progress if a single valid code point exceeded a tiny custom limit.
  if (end === start && start < totalChars) {
    const codePoint = fullText.codePointAt(start)!
    end = start + (codePoint > 0xffff ? 2 : 1)
  }

  const truncated = end < totalChars
  return {
    content: fullText.slice(start, end),
    offset: start,
    nextOffset: truncated ? end : null,
    totalChars,
    truncated
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false
      if (!deepEqual(a[key], b[key])) return false
    }
    return true
  }
  return false
}

function matchesJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case 'null':
      return value === null
    case 'boolean':
      return typeof value === 'boolean'
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isPlainRecord(value)
    default:
      return false
  }
}

const MAX_SCHEMA_DEPTH = 32
const MAX_SCHEMA_ISSUES = 50

/**
 * Deterministic, zero-dependency JSON Schema validator supporting Draft-07 / 2020-12 structured
 * output schemas for `tuff_session_send(outputSchema)` and `tuff_session_submit_output`.
 * Returns field-level validation issues (`{ path, message }`) for retryable model feedback.
 */
export function validateJsonSchema(
  schema: Record<string, unknown>,
  value: unknown
): OrchestrationOutputValidationIssue[] {
  const issues: OrchestrationOutputValidationIssue[] = []

  const visit = (node: unknown, target: unknown, path: string, depth: number): void => {
    if (issues.length >= MAX_SCHEMA_ISSUES) return
    if (depth > MAX_SCHEMA_DEPTH) {
      issues.push({ path, message: 'Schema validation depth exceeded maximum limit' })
      return
    }
    if (typeof node === 'boolean') {
      if (!node) {
        issues.push({ path, message: 'Value is forbidden by schema (false)' })
      }
      return
    }
    if (!isPlainRecord(node)) {
      issues.push({ path, message: 'Invalid JSON Schema definition' })
      return
    }

    if (node.nullable === true && target === null) {
      return
    }

    if (Object.prototype.hasOwnProperty.call(node, 'const')) {
      if (!deepEqual(target, node.const)) {
        issues.push({ path, message: `Expected constant value ${JSON.stringify(node.const)}` })
        return
      }
    }

    if (Array.isArray(node.enum)) {
      const matched = node.enum.some((candidate) => deepEqual(target, candidate))
      if (!matched) {
        issues.push({
          path,
          message: `Value must be one of ${JSON.stringify(node.enum)}`
        })
        return
      }
    }

    if (node.type !== undefined) {
      const allowedTypes = Array.isArray(node.type)
        ? node.type.filter((item): item is string => typeof item === 'string')
        : typeof node.type === 'string'
          ? [node.type]
          : []
      if (allowedTypes.length > 0 && !allowedTypes.some((type) => matchesJsonType(target, type))) {
        issues.push({
          path,
          message: `Expected type ${allowedTypes.join(' | ')}, received ${
            target === null ? 'null' : Array.isArray(target) ? 'array' : typeof target
          }`
        })
        return
      }
    }

    if (typeof target === 'string') {
      if (typeof node.minLength === 'number' && target.length < node.minLength) {
        issues.push({ path, message: `String length must be >= ${node.minLength}` })
      }
      if (typeof node.maxLength === 'number' && target.length > node.maxLength) {
        issues.push({ path, message: `String length must be <= ${node.maxLength}` })
      }
      if (typeof node.pattern === 'string') {
        try {
          const regex = new RegExp(node.pattern)
          if (!regex.test(target)) {
            issues.push({ path, message: `String does not match pattern /${node.pattern}/` })
          }
        } catch {
          issues.push({ path, message: `Invalid regex pattern in schema: ${node.pattern}` })
        }
      }
    }

    if (typeof target === 'number' && Number.isFinite(target)) {
      if (typeof node.minimum === 'number' && target < node.minimum) {
        issues.push({ path, message: `Number must be >= ${node.minimum}` })
      }
      if (typeof node.maximum === 'number' && target > node.maximum) {
        issues.push({ path, message: `Number must be <= ${node.maximum}` })
      }
      if (typeof node.exclusiveMinimum === 'number' && target <= node.exclusiveMinimum) {
        issues.push({ path, message: `Number must be > ${node.exclusiveMinimum}` })
      }
      if (typeof node.exclusiveMaximum === 'number' && target >= node.exclusiveMaximum) {
        issues.push({ path, message: `Number must be < ${node.exclusiveMaximum}` })
      }
      if (typeof node.multipleOf === 'number' && node.multipleOf > 0) {
        const ratio = target / node.multipleOf
        if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
          issues.push({ path, message: `Number must be a multiple of ${node.multipleOf}` })
        }
      }
    }

    if (Array.isArray(target)) {
      if (typeof node.minItems === 'number' && target.length < node.minItems) {
        issues.push({ path, message: `Array must contain at least ${node.minItems} item(s)` })
      }
      if (typeof node.maxItems === 'number' && target.length > node.maxItems) {
        issues.push({ path, message: `Array must contain at most ${node.maxItems} item(s)` })
      }
      if (node.uniqueItems === true) {
        for (let i = 0; i < target.length; i += 1) {
          for (let j = i + 1; j < target.length; j += 1) {
            if (deepEqual(target[i], target[j])) {
              issues.push({ path: `${path}[${j}]`, message: 'Array items must be unique' })
              break
            }
          }
        }
      }
      if (node.items !== undefined) {
        if (Array.isArray(node.items)) {
          for (let i = 0; i < Math.min(target.length, node.items.length); i += 1) {
            visit(node.items[i], target[i], `${path}[${i}]`, depth + 1)
          }
        } else {
          for (let i = 0; i < target.length; i += 1) {
            visit(node.items, target[i], `${path}[${i}]`, depth + 1)
          }
        }
      }
    }

    if (isPlainRecord(target)) {
      const properties = isPlainRecord(node.properties) ? node.properties : undefined
      if (Array.isArray(node.required)) {
        for (const reqKey of node.required) {
          if (typeof reqKey !== 'string') continue
          if (
            !Object.prototype.hasOwnProperty.call(target, reqKey) ||
            target[reqKey] === undefined
          ) {
            issues.push({
              path: path === '$' ? `$.${reqKey}` : `${path}.${reqKey}`,
              message: `Missing required property '${reqKey}'`
            })
          }
        }
      }

      if (properties) {
        for (const [propKey, propSchema] of Object.entries(properties)) {
          if (Object.prototype.hasOwnProperty.call(target, propKey)) {
            const propPath = path === '$' ? `$.${propKey}` : `${path}.${propKey}`
            visit(propSchema, target[propKey], propPath, depth + 1)
          }
        }
      }

      if (node.additionalProperties !== undefined) {
        for (const key of Object.keys(target)) {
          if (properties && Object.prototype.hasOwnProperty.call(properties, key)) continue
          const propPath = path === '$' ? `$.${key}` : `${path}.${key}`
          if (node.additionalProperties === false) {
            issues.push({ path: propPath, message: `Additional property '${key}' is not allowed` })
          } else if (isPlainRecord(node.additionalProperties)) {
            visit(node.additionalProperties, target[key], propPath, depth + 1)
          }
        }
      }
    }

    if (Array.isArray(node.allOf)) {
      for (const subSchema of node.allOf) {
        visit(subSchema, target, path, depth + 1)
      }
    }

    if (Array.isArray(node.anyOf) && node.anyOf.length > 0) {
      const anyMatched = node.anyOf.some((sub) =>
        isPlainRecord(sub) ? validateJsonSchema(sub, target).length === 0 : sub === true
      )
      if (!anyMatched) {
        issues.push({ path, message: 'Value did not match any schema in anyOf' })
      }
    }

    if (Array.isArray(node.oneOf) && node.oneOf.length > 0) {
      let matchCount = 0
      for (const sub of node.oneOf) {
        if (isPlainRecord(sub) ? validateJsonSchema(sub, target).length === 0 : sub === true) {
          matchCount += 1
        }
      }
      if (matchCount !== 1) {
        issues.push({
          path,
          message: `Value must match exactly one schema in oneOf (matched ${matchCount})`
        })
      }
    }

    if (node.not !== undefined) {
      const matched = isPlainRecord(node.not)
        ? validateJsonSchema(node.not, target).length === 0
        : node.not === true
      if (matched) {
        issues.push({ path, message: 'Value must not match schema in not' })
      }
    }
  }

  visit(schema, value, '$', 0)
  return issues
}

export function assertValidOutputSchema(schema: Record<string, unknown>, value: unknown): void {
  const issues = validateJsonSchema(schema, value)
  if (issues.length > 0) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.OutputSchemaValidationFailed,
      `Structured output failed JSON Schema validation (${issues.length} issue(s))`,
      { validationErrors: issues }
    )
  }
}

export function assertUtf8ByteLength(content: string, maxBytes: number): number {
  const byteSize = Buffer.byteLength(content, 'utf8')
  if (byteSize > maxBytes) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ArtifactTooLarge,
      `Artifact size ${byteSize} bytes exceeds limit of ${maxBytes} bytes`,
      { byteSize, maxBytes }
    )
  }
  return byteSize
}
