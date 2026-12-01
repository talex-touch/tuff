import type { RedactionSummary } from './types'

export const REDACTED_PLACEHOLDER = '[REDACTED]'

interface SecretPatternRule {
  id: string
  pattern: RegExp
  replaceWith?: string
}

const SECRET_TEXT_RULES: readonly SecretPatternRule[] = [
  {
    id: 'pem-private-key',
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  {
    id: 'openai-or-anthropic-key',
    pattern: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    id: 'stripe-secret-key',
    pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/gi,
  },
  {
    id: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gi,
  },
  {
    id: 'aws-access-key',
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  },
  {
    id: 'google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  },
  {
    id: 'slack-token',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/gi,
  },
  {
    id: 'npm-token',
    pattern: /\bnpm_[A-Za-z0-9]{20,}\b/gi,
  },
  {
    id: 'jwt-token',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    id: 'bearer-token',
    pattern: /\bBearer(?![ \t]+\[REDACTED\])[ \t]+[A-Za-z0-9._~+/=-]{8,}/gi,
    replaceWith: `Bearer ${REDACTED_PLACEHOLDER}`,
  },
  {
    id: 'basic-auth-token',
    pattern: /\bBasic(?![ \t]+\[REDACTED\])[ \t]+[A-Za-z0-9+/=]{12,}/gi,
    replaceWith: `Basic ${REDACTED_PLACEHOLDER}`,
  },
  {
    id: 'cookie-header',
    pattern: /\b(?:Set-Cookie|Cookie)[ \t]*:(?!\s*\[REDACTED\])[ \t]*[^\r\n]+/gi,
    replaceWith: `Cookie: ${REDACTED_PLACEHOLDER}`,
  },
  {
    id: 'url-embedded-credentials',
    pattern: /\b(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    replaceWith: '$1',
  },
  {
    id: 'kv-secret-assignment',
    pattern:
      /(['"`]?(?:api[_-]?key|secret(?:[_-]?key)?|password|passwd|pwd|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|id[_-]?token|private[_-]?key|client[_-]?secret|session[_-]?id|token|cookie)['"`]?[ \t]*[:=](?!\s*['"`]?\[REDACTED\])[ \t]*)(?:(['"`])[^'"`\r\n]*\2|[^\s,;'"}\]]+)/gi,
    replaceWith: `$1${REDACTED_PLACEHOLDER}`,
  },
]

const SENSITIVE_FIELD_NAMES = new Set([
  'password',
  'passwd',
  'pwd',
  'secret',
  'secretkey',
  'secret_key',
  'apikey',
  'api_key',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'authtoken',
  'auth_token',
  'idtoken',
  'id_token',
  'bearertoken',
  'bearer_token',
  'privatekey',
  'private_key',
  'clientsecret',
  'client_secret',
  'cookie',
  'cookies',
  'authorization',
  'sessionid',
  'session_id',
  'credentials',
])

const SENSITIVE_URL_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'id_token',
  'idtoken',
  'auth_token',
  'authtoken',
  'api_key',
  'apikey',
  'key',
  'secret',
  'secret_key',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'authorization',
  'bearer',
  'session',
  'session_id',
  'sessionid',
  'sid',
  'cookie',
  'sig',
  'signature',
  'x-api-key',
  'x-auth-token',
  'x-amz-security-token',
  'x-amz-credential',
  'x-amz-signature',
])

const PURE_SECRET_TITLE_HINT =
  /\b(?:api[_ -]?key|secret|password|passwd|private[_ -]?key|access[_ -]?token|refresh[_ -]?token|bearer[_ -]?token|cookie|credential|recovery[_ -]?code)\b/i

const QUERY_PLACEHOLDER_SENTINEL = '__TUFF_IMPORT_QUERY_PLACEHOLDER__'

export class RedactionAccumulator {
  private redactedFieldCount = 0
  private skippedSecretItemCount = 0
  private redactedUrlParamCount = 0
  private readonly rules = new Set<string>()

  recordField(ruleIds: readonly string[], count = 1): void {
    this.redactedFieldCount += count
    for (const id of ruleIds) this.rules.add(id)
  }

  recordUrlParams(count: number, ruleIds: readonly string[]): void {
    if (count <= 0) return
    this.redactedUrlParamCount += count
    this.redactedFieldCount += count
    for (const id of ruleIds) this.rules.add(id)
  }

  recordSkippedItem(ruleIds: readonly string[]): void {
    this.skippedSecretItemCount += 1
    for (const id of ruleIds) this.rules.add(id)
  }

  merge(summary: RedactionSummary): void {
    this.redactedFieldCount += summary.redactedFieldCount
    this.skippedSecretItemCount += summary.skippedSecretItemCount
    this.redactedUrlParamCount += summary.redactedUrlParamCount
    for (const rule of summary.matchedRules) this.rules.add(rule)
  }

  toSummary(): RedactionSummary {
    return {
      redactedFieldCount: this.redactedFieldCount,
      skippedSecretItemCount: this.skippedSecretItemCount,
      redactedUrlParamCount: this.redactedUrlParamCount,
      matchedRules: Array.from(this.rules).sort(),
    }
  }
}

export function isSensitiveFieldName(fieldName: string): boolean {
  const normalized = fieldName.trim().toLowerCase().replace(/-/g, '_')
  return SENSITIVE_FIELD_NAMES.has(normalized) || SENSITIVE_FIELD_NAMES.has(normalized.replace(/_/g, ''))
}

export function isSensitiveUrlParamName(paramName: string): boolean {
  const normalized = paramName.trim().toLowerCase()
  return (
    SENSITIVE_URL_QUERY_KEYS.has(normalized) ||
    SENSITIVE_URL_QUERY_KEYS.has(normalized.replace(/-/g, '_'))
  )
}

export interface TextRedactionResult {
  text: string
  redacted: boolean
  matchCount: number
  matchedRules: string[]
}

export function redactTextSecrets(input: string): TextRedactionResult {
  if (!input) {
    return { text: '', redacted: false, matchCount: 0, matchedRules: [] }
  }

  let output = input
  let matchCount = 0
  const matchedRules: string[] = []

  for (const rule of SECRET_TEXT_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags)
    let ruleMatches = 0
    output = output.replace(regex, (...args) => {
      ruleMatches += 1
      if (rule.replaceWith === undefined) {
        return REDACTED_PLACEHOLDER
      }
      // Support simple `$1` capture-group substitution without evaluating arbitrary templates
      const fullMatch = args[0] as string
      const group1 = typeof args[1] === 'string' ? args[1] : ''
      if (rule.replaceWith.includes('$1')) {
        return rule.replaceWith.replace('$1', () => group1)
      }
      void fullMatch
      return rule.replaceWith
    })
    if (ruleMatches > 0) {
      matchCount += ruleMatches
      matchedRules.push(rule.id)
    }
  }

  return {
    text: output,
    redacted: matchCount > 0,
    matchCount,
    matchedRules,
  }
}

export function containsSecret(input: string): boolean {
  if (!input) return false
  for (const rule of SECRET_TEXT_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags.replace('g', ''))
    if (regex.test(input)) return true
  }
  return false
}

export interface ScrubUrlResult {
  url: string | null
  redactedParamCount: number
  hadCredentials: boolean
  hadTextSecrets: boolean
  matchedRules: string[]
}

/**
 * Validates HTTP(S) URLs (including `{query}` templates), removes embedded user:pass
 * credentials, strips auth query/fragment parameters, and scrubs inline token literals.
 */
export function scrubUrlSecrets(rawUrl: string): ScrubUrlResult {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return {
      url: null,
      redactedParamCount: 0,
      hadCredentials: false,
      hadTextSecrets: false,
      matchedRules: [],
    }
  }

  const withSentinel = trimmed.replaceAll('{query}', QUERY_PLACEHOLDER_SENTINEL)
  let parsed: URL
  try {
    parsed = new URL(withSentinel)
  }
  catch {
    return {
      url: null,
      redactedParamCount: 0,
      hadCredentials: false,
      hadTextSecrets: false,
      matchedRules: [],
    }
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      url: null,
      redactedParamCount: 0,
      hadCredentials: false,
      hadTextSecrets: false,
      matchedRules: [],
    }
  }

  const matchedRules = new Set<string>()
  let hadCredentials = false
  if (parsed.username || parsed.password) {
    parsed.username = ''
    parsed.password = ''
    hadCredentials = true
    matchedRules.add('url-embedded-credentials')
  }

  let redactedParamCount = 0
  const keysToDelete: string[] = []
  for (const [key, value] of parsed.searchParams.entries()) {
    if (isSensitiveUrlParamName(key)) {
      keysToDelete.push(key)
      redactedParamCount += 1
      matchedRules.add('url-query-secret')
    }
    else if (value !== QUERY_PLACEHOLDER_SENTINEL && containsSecret(value)) {
      keysToDelete.push(key)
      redactedParamCount += 1
      matchedRules.add('url-query-secret-value')
    }
  }
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key)
  }

  if (parsed.hash) {
    const rawHash = parsed.hash.slice(1)
    if (rawHash.includes('=')) {
      const hashParams = new URLSearchParams(rawHash)
      let hashChanged = false
      for (const [key, value] of Array.from(hashParams.entries())) {
        if (isSensitiveUrlParamName(key) || containsSecret(value)) {
          hashParams.delete(key)
          redactedParamCount += 1
          hashChanged = true
          matchedRules.add('url-fragment-secret')
        }
      }
      if (hashChanged) {
        const rebuilt = hashParams.toString()
        parsed.hash = rebuilt ? `#${rebuilt}` : ''
      }
    }
    else if (containsSecret(rawHash)) {
      parsed.hash = ''
      redactedParamCount += 1
      matchedRules.add('url-fragment-secret')
    }
  }

  let restored = parsed
    .toString()
    .replaceAll(encodeURIComponent(QUERY_PLACEHOLDER_SENTINEL), '{query}')
    .replaceAll(QUERY_PLACEHOLDER_SENTINEL, '{query}')

  // Final defense-in-depth scrub on path segments in case a token was embedded in the path
  let hadTextSecrets = false
  if (containsSecret(restored)) {
    const scrubbed = redactTextSecrets(restored)
    restored = scrubbed.text
    hadTextSecrets = scrubbed.redacted
    for (const rule of scrubbed.matchedRules) matchedRules.add(rule)
  }

  return {
    url: restored,
    redactedParamCount,
    hadCredentials,
    hadTextSecrets,
    matchedRules: Array.from(matchedRules),
  }
}

export interface SanitizeSnippetResult {
  action: 'keep' | 'skip'
  title: string
  content: string
  redacted: boolean
  matchedRules: string[]
}

/**
 * Sanitizes snippet title and content.
 * - Pure secret snippets (PEM private keys, password-titled secrets, or content that reduces
 *   to only `[REDACTED]`/punctuation) are skipped completely so sensitive items never enter storage.
 * - Normal templates with an inline token (e.g. an example curl header) have the secret scrubbed
 *   to `[REDACTED]` and are verified secret-free before returning.
 */
export function sanitizeSnippetPayload(
  rawTitle: string,
  rawContent: string,
): SanitizeSnippetResult {
  const titleRedaction = redactTextSecrets(rawTitle)
  const contentRedaction = redactTextSecrets(rawContent)
  const matchedRules = Array.from(
    new Set([...titleRedaction.matchedRules, ...contentRedaction.matchedRules]),
  )

  const hadSecret = titleRedaction.redacted || contentRedaction.redacted
  if (!hadSecret) {
    return {
      action: 'keep',
      title: titleRedaction.text,
      content: contentRedaction.text,
      redacted: false,
      matchedRules: [],
    }
  }

  // Always skip private key snippets
  if (matchedRules.includes('pem-private-key')) {
    return {
      action: 'skip',
      title: titleRedaction.text,
      content: '',
      redacted: true,
      matchedRules,
    }
  }

  // Strip redacted placeholders and punctuation to determine if meaningful non-secret text remains
  const remaining = contentRedaction.text
    .replaceAll(REDACTED_PLACEHOLDER, '')
    .replace(/[\s:=,'"`{}\[\]()<>-]+/g, '')

  const looksLikeSecretContainer =
    remaining.length < 8 ||
    (PURE_SECRET_TITLE_HINT.test(rawTitle) && remaining.length < 40)

  if (looksLikeSecretContainer) {
    return {
      action: 'skip',
      title: titleRedaction.text,
      content: '',
      redacted: true,
      matchedRules,
    }
  }

  return {
    action: 'keep',
    title: titleRedaction.text,
    content: contentRedaction.text,
    redacted: true,
    matchedRules,
  }
}

/**
 * Recursively strips sensitive keys from arbitrary parsed objects before further handling.
 */
export function stripSensitiveObjectFields<T>(
  value: T,
  accumulator?: RedactionAccumulator,
  depth = 0,
): T {
  if (depth > 32 || value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(item => stripSensitiveObjectFields(item, accumulator, depth + 1)) as unknown as T
  }
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveFieldName(key)) {
      if (entry !== null && entry !== undefined && entry !== '') {
        accumulator?.recordField(['sensitive-object-field'])
      }
      continue
    }
    output[key] = stripSensitiveObjectFields(entry, accumulator, depth + 1)
  }
  return output as T
}
