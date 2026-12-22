import { hostRedactionPipeline, type HostRedactionPipeline } from './host-redaction-pipeline'
import {
  assertValidVaultKeyName,
  normalizeVaultReason,
  SecretVaultError,
  SecretVaultErrorCode,
  VAULT_MAX_BINDINGS,
  VAULT_OUTPUT_MAX_BYTES
} from './types'

const ALLOWED_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const METADATA_BLOCKED_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal'])
const PLACEHOLDER_PATTERN = /\{\{VAULT:([A-Z][A-Z0-9_]{1,63})\}\}/g
const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'api-key'
])
const MAX_REDIRECT_HOPS = 5
const DEFAULT_HTTP_TIMEOUT_MS = 30_000
const MAX_HTTP_TIMEOUT_MS = 120_000

export interface VaultHttpInput {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD'
  readonly url: string
  readonly headers?: Record<string, string>
  readonly body?: string
  /** Maps placeholder alias (or direct keyName) -> Vault keyName. */
  readonly bindings: Record<string, string>
  readonly reason: string
  readonly timeoutMs?: number
}

export interface VaultHttpOutput {
  readonly status: number
  readonly ok: boolean
  readonly finalUrl: string
  readonly redirectCount: number
  readonly strippedCrossOriginHeaders: boolean
  readonly headers: Record<string, string>
  readonly body: string
  readonly redactedCount: number
  readonly truncated: boolean
}

export interface VaultHttpProxyDeps {
  readonly resolveSecret: (keyName: string, reason: string, signal?: AbortSignal) => Promise<string>
  readonly isKillSwitchActive?: () => boolean
  readonly fetchImpl?: typeof fetch
  readonly redactor?: HostRedactionPipeline
}

function assertSafeTargetUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new SecretVaultError(SecretVaultErrorCode.InvalidInput, 'Invalid HTTP target URL')
  }
  const host = parsed.hostname.toLowerCase()
  if (METADATA_BLOCKED_HOSTS.has(host)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'Cloud metadata endpoints are forbidden for vault.http'
    )
  }
  if (parsed.protocol === 'https:') {
    return parsed
  }
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(host)) {
    return parsed
  }
  throw new SecretVaultError(
    SecretVaultErrorCode.InvalidInput,
    'vault.http requires https:// (or loopback http://127.0.0.1 for local testing)'
  )
}

function substitutePlaceholders(
  template: string,
  resolvedByAlias: ReadonlyMap<string, string>
): { value: string; substituted: boolean } {
  let substituted = false
  PLACEHOLDER_PATTERN.lastIndex = 0
  const value = template.replace(PLACEHOLDER_PATTERN, (_full, alias: string) => {
    const secret = resolvedByAlias.get(alias)
    if (secret === undefined) {
      throw new SecretVaultError(
        SecretVaultErrorCode.SecretMissing,
        `Unbound vault placeholder {{VAULT:${alias}}}`
      )
    }
    substituted = true
    return secret
  })
  return { value, substituted }
}

/**
 * Zero-plaintext host HTTP request proxy (`L105`, `secret-vault-broker-prd.md` §2 Phase 2).
 *
 * - Resolves authorized Vault secrets strictly inside the main process.
 * - Replaces `{{VAULT:ALIAS}}` placeholders in request headers/body.
 * - Follows redirects manually (`redirect: 'manual'`), **stripping `Authorization`, `Cookie`,
 *   `X-API-Key`, and every vault-injected header on any cross-origin redirect**.
 * - Scrubs all response headers and response body through `HostRedactionPipeline` BEFORE
 *   64 KiB truncation so zero secret plaintext or encoded variant can leak back to the model.
 */
export async function executeVaultHttpRequest(
  input: VaultHttpInput,
  deps: VaultHttpProxyDeps,
  signal?: AbortSignal
): Promise<VaultHttpOutput> {
  if (deps.isKillSwitchActive?.()) {
    throw new SecretVaultError(
      SecretVaultErrorCode.KillSwitchActive,
      'Secret Vault Kill-Switch is active'
    )
  }

  const method = String(input.method ?? '').toUpperCase()
  if (!ALLOWED_HTTP_METHODS.has(method)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      `Unsupported HTTP method: ${method}`
    )
  }
  const initialUrl = assertSafeTargetUrl(input.url)
  const reason = normalizeVaultReason(input.reason)

  const bindingEntries = Object.entries(input.bindings ?? {})
  if (bindingEntries.length === 0 || bindingEntries.length > VAULT_MAX_BINDINGS) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      `bindings must have between 1 and ${VAULT_MAX_BINDINGS} entries`
    )
  }

  const resolvedByAlias = new Map<string, string>()
  const secretValues: string[] = []
  for (const [alias, rawKeyName] of bindingEntries) {
    const validAlias = assertValidVaultKeyName(alias)
    const validKey = assertValidVaultKeyName(rawKeyName)
    const plaintext = await deps.resolveSecret(validKey, reason, signal)
    if (deps.isKillSwitchActive?.()) {
      throw new SecretVaultError(
        SecretVaultErrorCode.KillSwitchActive,
        'Secret Vault Kill-Switch activated during request preparation'
      )
    }
    resolvedByAlias.set(validAlias, plaintext)
    secretValues.push(plaintext)
  }

  const requestHeaders = new Map<string, string>()
  const secretBearingHeaderNames = new Set<string>()
  for (const [headerName, headerTemplate] of Object.entries(input.headers ?? {})) {
    const { value, substituted } = substitutePlaceholders(String(headerTemplate), resolvedByAlias)
    requestHeaders.set(headerName, value)
    if (substituted) {
      secretBearingHeaderNames.add(headerName.toLowerCase())
    }
  }

  let requestBody: string | undefined
  let bodyHasSecret = false
  if (typeof input.body === 'string') {
    const bodyResult = substitutePlaceholders(input.body, resolvedByAlias)
    requestBody = bodyResult.value
    bodyHasSecret = bodyResult.substituted
  }

  const timeoutMs = Math.min(
    MAX_HTTP_TIMEOUT_MS,
    Math.max(1_000, input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS)
  )
  const fetchImpl = deps.fetchImpl ?? fetch
  const redactor = deps.redactor ?? hostRedactionPipeline

  let currentUrl = initialUrl
  let currentMethod = method
  let currentBody = requestBody
  let redirectCount = 0
  let strippedCrossOriginHeaders = false
  let response: Response | null = null

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (deps.isKillSwitchActive?.()) {
      throw new SecretVaultError(
        SecretVaultErrorCode.KillSwitchActive,
        'Secret Vault Kill-Switch active'
      )
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const headersObj: Record<string, string> = {}
      for (const [k, v] of requestHeaders.entries()) {
        headersObj[k] = v
      }
      response = await fetchImpl(currentUrl.toString(), {
        method: currentMethod,
        headers: headersObj,
        body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
        redirect: 'manual',
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const isRedirect =
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308

    if (!isRedirect) {
      break
    }

    const location = response.headers.get('location')
    if (!location) {
      break
    }
    if (hop === MAX_REDIRECT_HOPS) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        `Too many redirects (max ${MAX_REDIRECT_HOPS})`
      )
    }

    const nextUrl = assertSafeTargetUrl(new URL(location, currentUrl).toString())
    const willDropBodyOnRedirect =
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && currentMethod === 'POST')

    if (nextUrl.origin !== currentUrl.origin) {
      // Cross-origin redirect: strictly block forwarding any secret-bearing request body (e.g. 307/308)
      if (
        bodyHasSecret &&
        currentBody !== undefined &&
        !willDropBodyOnRedirect &&
        currentMethod !== 'GET' &&
        currentMethod !== 'HEAD'
      ) {
        throw new SecretVaultError(
          SecretVaultErrorCode.InvalidInput,
          'Cross-origin redirect blocked because request body contains substituted vault secrets'
        )
      }
      // Cross-origin redirect: strictly strip auth & any header that received a vault secret!
      for (const headerName of Array.from(requestHeaders.keys())) {
        const lower = headerName.toLowerCase()
        if (SENSITIVE_REDIRECT_HEADERS.has(lower) || secretBearingHeaderNames.has(lower)) {
          requestHeaders.delete(headerName)
          strippedCrossOriginHeaders = true
        }
      }
    }
    if (willDropBodyOnRedirect) {
      currentMethod = 'GET'
      currentBody = undefined
    }
    currentUrl = nextUrl
    redirectCount += 1
  }

  if (!response) {
    throw new SecretVaultError(SecretVaultErrorCode.StorageError, 'vault.http produced no response')
  }

  const rawBody = await response.text()
  const redactedBody = redactor.redactText(rawBody, {
    channel: 'vault',
    extraSecrets: secretValues,
    maxBytes: VAULT_OUTPUT_MAX_BYTES
  })

  let headerRedactions = 0
  const safeHeaders: Record<string, string> = {}
  response.headers.forEach((val, key) => {
    const scrubbed = redactor.redactText(val, {
      channel: 'vault',
      extraSecrets: secretValues,
      maxBytes: 4096
    })
    headerRedactions += scrubbed.redactedCount
    safeHeaders[key] = scrubbed.text
  })

  const safeFinalUrl = redactor.redactText(currentUrl.toString(), {
    channel: 'vault',
    extraSecrets: secretValues,
    maxBytes: 2048
  })

  return {
    status: response.status,
    ok: response.ok,
    finalUrl: safeFinalUrl.text,
    redirectCount,
    strippedCrossOriginHeaders,
    headers: safeHeaders,
    body: redactedBody.text,
    redactedCount: redactedBody.redactedCount + headerRedactions + safeFinalUrl.redactedCount,
    truncated: redactedBody.truncated
  }
}
