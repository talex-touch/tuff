import { StorageList } from '@talex-touch/utils'

export const SYNC_LOCAL_ONLY_VIOLATION_CODE = 'SYNC_LOCAL_ONLY_VIOLATION' as const

export const SYNC_ALLOWED_STORAGE_KEYS: readonly string[] = [
  StorageList.APP_SETTING,
  StorageList.OPENERS,
  StorageList.IntelligenceConfig,
  StorageList.STORE_SOURCES,
  'intelligence/prompt-library',
  'division-box/preferences'
] as const

const DEVICE_LOCAL_APP_SETTING_KEYS = new Set(['auth', 'security', 'sync', 'dev'])

const PLUGIN_SYNC_QUALIFIED_PREFIX = 'plugin::'
const CONVERSATION_SYNC_QUALIFIED_PREFIX = 'conversation::'

const MAX_TRAVERSAL_DEPTH = 32
const MAX_TRAVERSAL_NODES = 25_000

export interface ForbiddenDomainRule {
  readonly domain: string
  readonly qualifiedNamePattern: RegExp
  readonly keyPattern?: RegExp
}

export const FORBIDDEN_SYNC_DOMAIN_RULES: readonly ForbiddenDomainRule[] = [
  {
    domain: 'secret-vault',
    qualifiedNamePattern: /(?:^|[/:._-])(?:secret[-_]?vault|vault\.[a-z0-9_.-]+)(?:$|[/:._-])/i,
    keyPattern: /^(?:secret[-_]?vault|secretVault|vault\.[a-z0-9_.-]+)$/i
  },
  {
    domain: 'orchestration',
    qualifiedNamePattern: /(?:^|[/:._-])(?:orchestration[_-]|session[-_]?orchestration)/i,
    keyPattern:
      /^(?:orchestration[_-].+|orchestrationSessionId|orchestrationRunId|orchestrationState|sessionOrchestration)$/i
  },
  {
    domain: 'browser-connections',
    qualifiedNamePattern: /(?:^|[/:._-])browser[-_]?connections?(?:$|[/:._-])/i,
    keyPattern: /^(?:browser[-_]?connections?|browserConnections?)$/i
  },
  {
    domain: 'launcher-widgets-local',
    qualifiedNamePattern: /(?:^|[/:._-])launcher[-_]?widgets?[-_]?local(?:$|[/:._-])/i,
    keyPattern: /^(?:launcher[-_]?widgets?[-_]?local|launcherWidgetsLocal)$/i
  },
  {
    domain: 'cli-switch-handoff',
    qualifiedNamePattern:
      /(?:^|[/:._-])(?:cli[-_]?switch|provider[-_]?handoff|cliSwitch|providerHandoff)(?:$|[/:._-])/i,
    keyPattern: /^(?:cli[-_]?switch|cliSwitch|provider[-_]?handoff|providerHandoff)$/i
  },
  {
    domain: 'local-host-storage',
    qualifiedNamePattern:
      /(?:^|[/:._-])(?:local[-_]?secret|secure[-_]?store|mcp[-_]?host[-_]?settings|account\.ini|sentry[-_]?config|flow[-_]?consent)(?:$|[/:._-])/i
  }
] as const

const FORBIDDEN_PLUGIN_FILENAME_PATTERN =
  /(?:^|\/)(?:\.env(?:\..+)?|secrets?(?:\.[^/]+)?|credentials?(?:\.[^/]+)?|vault(?:\.[^/]+)?|.*\.(?:key|pem|p12|pfx|jks))$/i

/**
 * Keys that must NEVER hold plaintext credentials or secrets in outbound sync payloads.
 * Note: safe metadata flags like `hasCredential`, `authRef`, and `tokenCount` are intentionally
 * NOT matched by this pattern.
 */
const STRICT_CREDENTIAL_KEY_PATTERN =
  /^(?:api[-_]?key|apiKey|access[-_]?token|accessToken|refresh[-_]?token|refreshToken|secret[-_]?key|secretKey|private[-_]?key|privateKey|password|passwd|passphrase|bearer[-_]?token|bearerToken|client[-_]?secret|clientSecret|auth[-_]?token|authToken|session[-_]?token|sessionToken|sync[-_]?token|syncToken|sync[-_]?payload[-_]?key|syncPayloadKey|local[-_]?secret|localSecret|master[-_]?key|masterKey|id[-_]?token|idToken|oauth[-_]?token|oauthToken|signing[-_]?key|signingKey|cookie|cookies|authorization)$/i

const SECRET_VALUE_PATTERNS: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  {
    label: 'private-key-pem',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
  },
  {
    label: 'provider-api-key',
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/
  },
  {
    label: 'github-token',
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/
  },
  {
    label: 'aws-access-key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/
  },
  {
    label: 'bearer-credential',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i
  },
  {
    label: 'jwt-token',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/
  }
] as const

export interface SyncLocalOnlyViolationDetails {
  readonly code: typeof SYNC_LOCAL_ONLY_VIOLATION_CODE
  readonly qualifiedName: string
  readonly matchedDomain: string
  readonly reason: string
  readonly fieldPath?: string
}

export class SyncLocalOnlyViolationError extends Error {
  readonly code = SYNC_LOCAL_ONLY_VIOLATION_CODE
  readonly qualifiedName: string
  readonly matchedDomain: string
  readonly reason: string
  readonly fieldPath?: string

  constructor(details: SyncLocalOnlyViolationDetails) {
    const location = details.fieldPath ? ` at ${details.fieldPath}` : ''
    super(
      `Sync outbound tripwire blocked "${details.qualifiedName}" (${details.matchedDomain}${location}): ${details.reason}`
    )
    this.name = 'SyncLocalOnlyViolationError'
    this.qualifiedName = details.qualifiedName
    this.matchedDomain = details.matchedDomain
    this.reason = details.reason
    this.fieldPath = details.fieldPath
  }
}

export type SyncLocalOnlyCheckResult =
  | { readonly ok: true }
  | ({ readonly ok: false } & SyncLocalOnlyViolationDetails)

export interface CheckSyncPayloadLocalOnlyInput {
  readonly qualifiedName: string
  readonly payload: unknown
  readonly allowedStorageKeys?: readonly string[]
}

function failViolation(
  qualifiedName: string,
  matchedDomain: string,
  reason: string,
  fieldPath?: string
): SyncLocalOnlyCheckResult {
  return {
    ok: false,
    code: SYNC_LOCAL_ONLY_VIOLATION_CODE,
    qualifiedName,
    matchedDomain,
    reason,
    ...(fieldPath ? { fieldPath } : {})
  }
}

function checkQualifiedNamePolicy(
  rawQualifiedName: string,
  allowedStorageKeys: readonly string[]
): SyncLocalOnlyCheckResult | null {
  const qualifiedName = typeof rawQualifiedName === 'string' ? rawQualifiedName.trim() : ''
  if (!qualifiedName) {
    return failViolation(rawQualifiedName || '<empty>', 'allowlist', 'Qualified sync name is empty')
  }

  for (const rule of FORBIDDEN_SYNC_DOMAIN_RULES) {
    if (rule.qualifiedNamePattern.test(qualifiedName)) {
      return failViolation(
        qualifiedName,
        rule.domain,
        `Qualified sync name matches forbidden local-only domain "${rule.domain}"`
      )
    }
  }

  if (allowedStorageKeys.includes(qualifiedName)) {
    return null
  }

  if (qualifiedName.startsWith(PLUGIN_SYNC_QUALIFIED_PREFIX)) {
    const body = qualifiedName.slice(PLUGIN_SYNC_QUALIFIED_PREFIX.length)
    const sep = body.indexOf('::')
    if (sep <= 0) {
      return failViolation(qualifiedName, 'allowlist', 'Malformed plugin sync qualified name')
    }
    const pluginName = body.slice(0, sep).trim()
    const fileName = body.slice(sep + 2).trim()
    if (!pluginName || !fileName || fileName.includes('..')) {
      return failViolation(
        qualifiedName,
        'allowlist',
        'Invalid plugin sync target or path traversal'
      )
    }
    if (FORBIDDEN_PLUGIN_FILENAME_PATTERN.test(fileName)) {
      return failViolation(
        qualifiedName,
        'credentials',
        'Plugin file name matches forbidden local-only secret/credential pattern'
      )
    }
    return null
  }

  if (qualifiedName.startsWith(CONVERSATION_SYNC_QUALIFIED_PREFIX)) {
    const encodedId = qualifiedName.slice(CONVERSATION_SYNC_QUALIFIED_PREFIX.length).trim()
    if (!encodedId || encodedId === '__all__') {
      return failViolation(
        qualifiedName,
        'allowlist',
        'Conversation sync target must identify a concrete conversation'
      )
    }
    let decodedId = encodedId
    try {
      decodedId = decodeURIComponent(encodedId)
    } catch {
      return failViolation(
        qualifiedName,
        'allowlist',
        'Conversation sync identifier is not valid URI encoding'
      )
    }
    for (const rule of FORBIDDEN_SYNC_DOMAIN_RULES) {
      if (rule.qualifiedNamePattern.test(decodedId)) {
        return failViolation(
          qualifiedName,
          rule.domain,
          `Conversation identifier matches forbidden local-only domain "${rule.domain}"`
        )
      }
    }
    return null
  }

  return failViolation(
    qualifiedName,
    'allowlist',
    'Qualified sync name is not in the outbound sync allowlist'
  )
}

function isNonEmptySensitiveValue(key: string, value: unknown): boolean {
  if (value === undefined) return false
  // Own `apiKey` is strictly forbidden in synced provider DTOs (even empty string) per privacy-data-lifecycle.md.
  if (/^api[-_]?key$|^apiKey$/i.test(key)) {
    return value !== null
  }
  if (value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'object') return true
  return false
}

function detectSecretValuePattern(value: string): string | null {
  if (value.length < 16) return null
  for (const rule of SECRET_VALUE_PATTERNS) {
    if (rule.pattern.test(value)) {
      return rule.label
    }
  }
  return null
}

function inspectPayloadTree(
  qualifiedName: string,
  rootPayload: unknown
): SyncLocalOnlyCheckResult | null {
  const isAppSetting = qualifiedName === StorageList.APP_SETTING || qualifiedName === 'app-setting'
  const isConversation = qualifiedName.startsWith(CONVERSATION_SYNC_QUALIFIED_PREFIX)

  if (rootPayload && typeof rootPayload === 'object' && !Array.isArray(rootPayload)) {
    const topRecord = rootPayload as Record<string, unknown>
    if (isAppSetting) {
      for (const localKey of DEVICE_LOCAL_APP_SETTING_KEYS) {
        if (Object.hasOwn(topRecord, localKey) && topRecord[localKey] !== undefined) {
          return failViolation(
            qualifiedName,
            'device-local-settings',
            `App setting payload must strip device-local section "${localKey}" before sync`,
            localKey
          )
        }
      }
    }
    if (isConversation) {
      if (
        Object.hasOwn(topRecord, 'projectId') &&
        topRecord.projectId !== null &&
        topRecord.projectId !== undefined &&
        String(topRecord.projectId).trim().length > 0
      ) {
        return failViolation(
          qualifiedName,
          'project-local-conversation',
          'Project-bound conversations are local-only and cannot be synced',
          'projectId'
        )
      }
    }
  }

  const visited = new WeakSet<object>()
  let inspectedNodes = 0

  interface StackItem {
    value: unknown
    path: string
    depth: number
  }

  const stack: StackItem[] = [{ value: rootPayload, path: '', depth: 0 }]

  while (stack.length > 0) {
    const current = stack.pop()!
    inspectedNodes += 1
    if (inspectedNodes > MAX_TRAVERSAL_NODES) {
      return failViolation(
        qualifiedName,
        'payload-bounds',
        'Sync payload exceeded outbound safety inspection node budget',
        current.path || undefined
      )
    }

    const { value, path, depth } = current
    if (value === null || value === undefined) continue

    if (typeof value === 'string') {
      const secretMatch = detectSecretValuePattern(value)
      if (secretMatch) {
        return failViolation(
          qualifiedName,
          'credentials',
          `Payload string matched plaintext credential signature (${secretMatch})`,
          path || undefined
        )
      }
      continue
    }

    if (typeof value !== 'object') continue

    if (depth >= MAX_TRAVERSAL_DEPTH) {
      return failViolation(
        qualifiedName,
        'payload-bounds',
        'Sync payload exceeded maximum nesting depth during local-only safety check',
        path || undefined
      )
    }

    if (visited.has(value)) continue
    visited.add(value)

    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({
          value: value[i],
          path: path ? `${path}[${i}]` : `[${i}]`,
          depth: depth + 1
        })
      }
      continue
    }

    const keys = Object.keys(value as Record<string, unknown>)
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i]
      const fieldPath = path ? `${path}.${key}` : key
      const fieldValue = (value as Record<string, unknown>)[key]

      for (const rule of FORBIDDEN_SYNC_DOMAIN_RULES) {
        if (rule.keyPattern?.test(key) && fieldValue !== undefined) {
          return failViolation(
            qualifiedName,
            rule.domain,
            `Payload contains forbidden local-only domain key "${key}"`,
            fieldPath
          )
        }
      }

      if (STRICT_CREDENTIAL_KEY_PATTERN.test(key) && isNonEmptySensitiveValue(key, fieldValue)) {
        return failViolation(
          qualifiedName,
          'credentials',
          `Payload contains forbidden plaintext credential key "${key}"`,
          fieldPath
        )
      }

      stack.push({
        value: fieldValue,
        path: fieldPath,
        depth: depth + 1
      })
    }
  }

  return null
}

/**
 * Evaluates whether a sync item (`qualifiedName` + `payload`) is allowed to leave the device.
 * Never throws; returns a structured verdict without exposing raw secret values.
 */
export function checkSyncPayloadLocalOnlySafety(
  input: CheckSyncPayloadLocalOnlyInput
): SyncLocalOnlyCheckResult {
  const allowedStorageKeys = input.allowedStorageKeys ?? SYNC_ALLOWED_STORAGE_KEYS
  const nameViolation = checkQualifiedNamePolicy(input.qualifiedName, allowedStorageKeys)
  if (nameViolation) {
    return nameViolation
  }

  let payloadToInspect: unknown = input.payload
  if (typeof input.payload === 'string') {
    const trimmed = input.payload.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        payloadToInspect = JSON.parse(trimmed)
      } catch {
        payloadToInspect = input.payload
      }
    }
  }

  const payloadViolation = inspectPayloadTree(input.qualifiedName.trim(), payloadToInspect)
  if (payloadViolation) {
    return payloadViolation
  }

  return { ok: true }
}

/**
 * Strict outbound tripwire invoked before encryption and push.
 * Throws `SyncLocalOnlyViolationError` (`code = 'SYNC_LOCAL_ONLY_VIOLATION'`) on any violation.
 */
export function assertSyncPayloadLocalOnlySafe(input: CheckSyncPayloadLocalOnlyInput): void {
  const verdict = checkSyncPayloadLocalOnlySafety(input)
  if (!verdict.ok) {
    throw new SyncLocalOnlyViolationError({
      code: verdict.code,
      qualifiedName: verdict.qualifiedName,
      matchedDomain: verdict.matchedDomain,
      reason: verdict.reason,
      fieldPath: verdict.fieldPath
    })
  }
}
