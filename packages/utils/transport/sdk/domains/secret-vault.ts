import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

/**
 * Host-only Secret Vault Broker domain SDK.
 *
 * Strictly zero-plaintext surface: renderer settings views can inspect entry
 * metadata (set/unset status, sensitivity, policy, last-used time), manage
 * lifecycle controls (add/update/delete, master passphrase lock/unlock, global
 * kill-switch, clear-all), and paginate audit logs, but NEVER read plaintext
 * secret values back over IPC.
 */

export type SecretVaultSensitivity = 'standard' | 'locked'
export type SecretVaultApprovalPolicy = 'always_ask' | 'touch_id' | 'lease'
export type SecretVaultStorageBackend = 'local-secret' | 'local-secret+passphrase'
export type SecretVaultCaller = 'mcp-host' | 'cli' | 'home-agent' | 'askpass'
export type SecretVaultAuditAction = 'list' | 'ensure' | 'run' | 'write_env' | 'askpass' | 'admin'
export type SecretVaultAuditDecision = 'approved' | 'denied' | 'timeout' | 'kill_switch' | 'blocked'
export type SecretVaultAuditStatus = 'success' | 'error'

export const SecretVaultErrorCode = {
  Disabled: 'VAULT_DISABLED',
  KillSwitchActive: 'VAULT_KILL_SWITCH_ACTIVE',
  InvalidKeyName: 'VAULT_INVALID_KEY_NAME',
  InvalidInput: 'VAULT_INVALID_INPUT',
  QueueFull: 'VAULT_QUEUE_FULL',
  PromptUnavailable: 'VAULT_PROMPT_UNAVAILABLE',
  UserDenied: 'VAULT_USER_DENIED',
  PromptTimeout: 'VAULT_PROMPT_TIMEOUT',
  MasterLocked: 'VAULT_MASTER_LOCKED',
  PassphraseInvalid: 'VAULT_PASSPHRASE_INVALID',
  EnvPathForbidden: 'VAULT_ENV_PATH_FORBIDDEN',
  EnvNotIgnored: 'VAULT_ENV_NOT_IGNORED',
  SecretMissing: 'VAULT_SECRET_MISSING',
  ExecTimeout: 'VAULT_EXEC_TIMEOUT',
  BiometricUnsupported: 'VAULT_BIOMETRIC_UNSUPPORTED',
  StorageError: 'VAULT_STORAGE_ERROR',
} as const

export type SecretVaultErrorCodeValue = (typeof SecretVaultErrorCode)[keyof typeof SecretVaultErrorCode]

export interface SecretVaultEntryView {
  id: string
  keyName: string
  label: string
  sensitivity: SecretVaultSensitivity
  approvalPolicy: SecretVaultApprovalPolicy
  leaseTtlSeconds: number
  storageBackend: SecretVaultStorageBackend
  /** Indicates whether encrypted material is stored; never exposes plaintext. */
  hasValue: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export interface SecretVaultAuditLogView {
  id: string
  callId: string
  caller: SecretVaultCaller
  action: SecretVaultAuditAction
  keyNames: string[]
  decision: SecretVaultAuditDecision
  status: SecretVaultAuditStatus
  errorCode: string | null
  durationMs: number
  createdAt: number
}

export interface SecretVaultUiState {
  enabled: boolean
  killSwitchActive: boolean
  locked: boolean
  masterPassphraseConfigured: boolean
  bridgeRunning: boolean
  bridgeEndpoint: string | null
  totalEntries: number
  totalAuditLogs: number
  touchIdAvailable: boolean
}

export interface SecretVaultPageRequest {
  page: number
  pageSize: number
}

export interface SecretVaultEntriesPage {
  items: SecretVaultEntryView[]
  total: number
  page: number
  pageSize: number
}

export interface SecretVaultAuditLogsPage {
  items: SecretVaultAuditLogView[]
  total: number
  page: number
  pageSize: number
}

export interface SecretVaultUpsertRequest {
  keyName: string
  label: string
  /** Operation-local transient input only; never echoed back by any API. */
  value?: string
  sensitivity: SecretVaultSensitivity
  approvalPolicy: SecretVaultApprovalPolicy
  leaseTtlSeconds?: number
}

export interface SecretVaultUpsertResult {
  ok: boolean
  entry?: SecretVaultEntryView
  errorCode?: SecretVaultErrorCodeValue | string
}

export interface SecretVaultDeleteResult {
  ok: boolean
  errorCode?: SecretVaultErrorCodeValue | string
}

export interface SecretVaultUnlockResult {
  ok: boolean
  errorCode?: SecretVaultErrorCodeValue | string
  state: SecretVaultUiState
}

export interface SecretVaultClearAllResult {
  ok: boolean
  clearedEntries: number
  clearedAuditLogs: number
  errorCode?: SecretVaultErrorCodeValue | string
}

export const SecretVaultEvents = {
  getState: defineEvent('secret-vault')
    .module('api')
    .event('get-state')
    .define<void, SecretVaultUiState>(),
  listEntries: defineEvent('secret-vault')
    .module('api')
    .event('list-entries')
    .define<SecretVaultPageRequest, SecretVaultEntriesPage>(),
  upsertEntry: defineEvent('secret-vault')
    .module('api')
    .event('upsert-entry')
    .define<SecretVaultUpsertRequest, SecretVaultUpsertResult>(),
  deleteEntry: defineEvent('secret-vault')
    .module('api')
    .event('delete-entry')
    .define<{ keyName: string }, SecretVaultDeleteResult>(),
  listAuditLogs: defineEvent('secret-vault')
    .module('api')
    .event('list-audit-logs')
    .define<SecretVaultPageRequest, SecretVaultAuditLogsPage>(),
  setKillSwitch: defineEvent('secret-vault')
    .module('api')
    .event('set-kill-switch')
    .define<{ active: boolean }, SecretVaultUiState>(),
  unlockMaster: defineEvent('secret-vault')
    .module('api')
    .event('unlock-master')
    .define<{ passphrase: string }, SecretVaultUnlockResult>(),
  lockMaster: defineEvent('secret-vault')
    .module('api')
    .event('lock-master')
    .define<void, SecretVaultUiState>(),
  clearAll: defineEvent('secret-vault')
    .module('api')
    .event('clear-all')
    .define<{ confirm: 'clear-all-vault-data' }, SecretVaultClearAllResult>(),
} as const

export interface SecretVaultSdk {
  getState: () => Promise<SecretVaultUiState>
  listEntries: (request: SecretVaultPageRequest) => Promise<SecretVaultEntriesPage>
  upsertEntry: (request: SecretVaultUpsertRequest) => Promise<SecretVaultUpsertResult>
  deleteEntry: (keyName: string) => Promise<SecretVaultDeleteResult>
  listAuditLogs: (request: SecretVaultPageRequest) => Promise<SecretVaultAuditLogsPage>
  setKillSwitch: (active: boolean) => Promise<SecretVaultUiState>
  unlockMaster: (passphrase: string) => Promise<SecretVaultUnlockResult>
  lockMaster: () => Promise<SecretVaultUiState>
  clearAll: (confirm: 'clear-all-vault-data') => Promise<SecretVaultClearAllResult>
}

export function createSecretVaultSdk(
  transport: Pick<ITuffTransport, 'send'>,
): SecretVaultSdk {
  return {
    getState: () => transport.send(SecretVaultEvents.getState, undefined),
    listEntries: request => transport.send(SecretVaultEvents.listEntries, request),
    upsertEntry: request => transport.send(SecretVaultEvents.upsertEntry, request),
    deleteEntry: keyName => transport.send(SecretVaultEvents.deleteEntry, { keyName }),
    listAuditLogs: request => transport.send(SecretVaultEvents.listAuditLogs, request),
    setKillSwitch: active => transport.send(SecretVaultEvents.setKillSwitch, { active }),
    unlockMaster: passphrase => transport.send(SecretVaultEvents.unlockMaster, { passphrase }),
    lockMaster: () => transport.send(SecretVaultEvents.lockMaster, undefined),
    clearAll: confirm => transport.send(SecretVaultEvents.clearAll, { confirm }),
  }
}
