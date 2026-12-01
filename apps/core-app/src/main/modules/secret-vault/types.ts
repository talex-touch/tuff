import type {
  SecretVaultApprovalPolicy,
  SecretVaultAuditAction,
  SecretVaultAuditDecision,
  SecretVaultAuditLogView,
  SecretVaultAuditStatus,
  SecretVaultCaller,
  SecretVaultEntryView,
  SecretVaultErrorCodeValue,
  SecretVaultSensitivity,
  SecretVaultStorageBackend,
  SecretVaultUiState
} from '@talex-touch/utils/transport/sdk/domains/secret-vault'
import { SecretVaultErrorCode } from '@talex-touch/utils/transport/sdk/domains/secret-vault'

export type {
  SecretVaultApprovalPolicy,
  SecretVaultAuditAction,
  SecretVaultAuditDecision,
  SecretVaultAuditLogView,
  SecretVaultAuditStatus,
  SecretVaultCaller,
  SecretVaultEntryView,
  SecretVaultErrorCodeValue,
  SecretVaultSensitivity,
  SecretVaultStorageBackend,
  SecretVaultUiState
}
export { SecretVaultErrorCode }

export const VAULT_KEY_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/
export const VAULT_MAX_LABEL_LENGTH = 120
export const VAULT_MAX_REASON_LENGTH = 200
export const VAULT_MAX_HINT_LENGTH = 80
export const VAULT_MIN_LEASE_TTL_SECONDS = 60
export const VAULT_MAX_LEASE_TTL_SECONDS = 1800
export const VAULT_DEFAULT_EPHEMERAL_TTL_MS = 180_000
export const VAULT_MAX_EPHEMERAL_TTL_MS = 600_000
export const VAULT_DEFAULT_KEK_IDLE_TTL_MS = 15 * 60 * 1000
export const VAULT_PROMPT_TIMEOUT_MS = 120_000
export const VAULT_PROMPT_QUEUE_MAX = 8
export const VAULT_OUTPUT_MAX_BYTES = 64 * 1024
export const VAULT_DEFAULT_RUN_TIMEOUT_MS = 60_000
export const VAULT_MAX_RUN_TIMEOUT_MS = 300_000
export const VAULT_MAX_ENSURE_KEYS = 8
export const VAULT_MAX_BINDINGS = 16
export const VAULT_MIN_SECRET_BYTES = 4
export const VAULT_SECURE_STORE_PREFIX = 'vault.'
export const VAULT_SECURE_STORE_PURPOSE = 'secret-vault-entry'
export const VAULT_MASTER_VERIFIER_KEY = 'vault.master.verifier'
export const VAULT_MASTER_VERIFIER_PURPOSE = 'secret-vault-master'

export interface SecretVaultClock {
  now: () => number
}

export const systemVaultClock: SecretVaultClock = {
  now: () => Date.now()
}

export class SecretVaultError extends Error {
  readonly code: SecretVaultErrorCodeValue

  constructor(code: SecretVaultErrorCodeValue, message: string) {
    super(message)
    this.name = 'SecretVaultError'
    this.code = code
  }
}

export function isSecretVaultError(error: unknown): error is SecretVaultError {
  return error instanceof SecretVaultError
}

export function assertValidVaultKeyName(keyName: unknown): string {
  if (typeof keyName !== 'string') {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidKeyName,
      'Secret key name must be a string matching ^[A-Z][A-Z0-9_]{1,63}$'
    )
  }
  const trimmed = keyName.trim()
  if (!VAULT_KEY_NAME_REGEX.test(trimmed)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidKeyName,
      'Secret key name must match ^[A-Z][A-Z0-9_]{1,63}$'
    )
  }
  return trimmed
}

export function normalizeVaultLabel(label: unknown, fallbackKeyName: string): string {
  const raw = typeof label === 'string' ? label.trim() : ''
  return (raw || fallbackKeyName).slice(0, VAULT_MAX_LABEL_LENGTH)
}

export function normalizeVaultReason(reason: unknown): string {
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'A non-empty reason (max 200 chars) is required'
    )
  }
  return reason.trim().slice(0, VAULT_MAX_REASON_LENGTH)
}

export function normalizeVaultLeaseTtlSeconds(
  policy: SecretVaultApprovalPolicy,
  leaseTtlSeconds?: number
): number {
  if (policy !== 'lease') return 0
  const candidate =
    typeof leaseTtlSeconds === 'number' && Number.isFinite(leaseTtlSeconds)
      ? Math.floor(leaseTtlSeconds)
      : 300
  return Math.min(VAULT_MAX_LEASE_TTL_SECONDS, Math.max(VAULT_MIN_LEASE_TTL_SECONDS, candidate))
}

export function isValidSensitivity(value: unknown): value is SecretVaultSensitivity {
  return value === 'standard' || value === 'locked'
}

export function isValidApprovalPolicy(value: unknown): value is SecretVaultApprovalPolicy {
  return value === 'always_ask' || value === 'touch_id' || value === 'lease'
}

export interface VaultListOutput {
  killSwitchActive: boolean
  locked: boolean
  entries: Array<{
    keyName: string
    label: string
    sensitivity: SecretVaultSensitivity
    approvalPolicy: SecretVaultApprovalPolicy
    lastUsedAt: number | null
  }>
}

export interface VaultEnsureKeyRequest {
  keyName: string
  reason: string
  hint?: string
}

export interface VaultEnsureInput {
  keys: VaultEnsureKeyRequest[]
}

export type VaultEnsureKeyState = 'ready' | 'ephemeral_ready' | 'denied' | 'timeout' | 'unavailable'

export interface VaultEnsureKeyResult {
  keyName: string
  state: VaultEnsureKeyState
  expiresAt?: number
}

export interface VaultEnsureOutput {
  results: VaultEnsureKeyResult[]
}

export interface VaultRunInput {
  argv: string[]
  cwd: string
  bindings: Record<string, string>
  reason: string
  timeoutMs?: number
}

export interface VaultRunOutput {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  redactedCount: number
  truncated: boolean
  timedOut?: boolean
}

export interface VaultWriteEnvInput {
  filePath: string
  workspaceRoot: string
  bindings: Record<string, string>
  reason: string
  ensureMissing?: boolean
}

export interface VaultWriteEnvOutput {
  filePath: string
  writtenKeys: string[]
  skippedKeys: string[]
}

export interface SecretVaultEntryRecord {
  id: string
  keyName: string
  label: string
  sensitivity: SecretVaultSensitivity
  approvalPolicy: SecretVaultApprovalPolicy
  leaseTtlSeconds: number
  storageBackend: SecretVaultStorageBackend
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}
