import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  SecretVaultAuditLogsPage,
  SecretVaultClearAllResult,
  SecretVaultDeleteResult,
  SecretVaultEntriesPage,
  SecretVaultEntryView,
  SecretVaultPageRequest,
  SecretVaultUiState,
  SecretVaultUnlockResult,
  SecretVaultUpsertRequest,
  SecretVaultUpsertResult
} from '@talex-touch/utils/transport/sdk/domains/secret-vault'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { randomUUID } from 'node:crypto'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import { SecretVaultEvents } from '@talex-touch/utils/transport/sdk/domains/secret-vault'
import { app, powerMonitor } from 'electron'
import { isBetaFeatureEnabled } from '../../../shared/beta-features'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { resolveRuntimeRootPath } from '../../utils/app-root-path'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import {
  getMainConfig,
  subscribeMainConfig,
  useMainStorage,
  waitForMainStorageReady
} from '../storage'
import { runBlindCommand, validateBlindCommandInput } from './blind-runner'
import {
  startVaultBridgeServer,
  type VaultBridgeServerHandle,
  type VaultBridgeServerOptions
} from './bridge-server'
import { SecretVaultCryptoStore } from './crypto-store'
import { validateEnvWriteTarget, writeVaultEnvFile } from './env-file-writer'
import {
  createElectronSecretPromptPort,
  SecretPromptCoordinator,
  type PromptTimerApi,
  type SecretPromptPort
} from './prompt-window'
import { SecretVaultRepository } from './repository'
import {
  assertValidVaultKeyName,
  isSecretVaultError,
  isValidApprovalPolicy,
  isValidSensitivity,
  normalizeVaultLabel,
  normalizeVaultLeaseTtlSeconds,
  normalizeVaultReason,
  SecretVaultError,
  SecretVaultErrorCode,
  systemVaultClock,
  VAULT_MAX_BINDINGS,
  VAULT_MAX_ENSURE_KEYS,
  VAULT_MAX_HINT_LENGTH,
  type SecretVaultAuditAction,
  type SecretVaultAuditDecision,
  type SecretVaultCaller,
  type SecretVaultClock,
  type SecretVaultEntryRecord,
  type VaultEnsureInput,
  type VaultEnsureKeyResult,
  type VaultEnsureOutput,
  type VaultListOutput,
  type VaultRunInput,
  type VaultRunOutput,
  type VaultWriteEnvInput,
  type VaultWriteEnvOutput
} from './types'

export * from './askpass-broker'
export * from './blind-runner'
export * from './bridge-server'
export * from './crypto-store'
export * from './env-file-writer'
export * from './host-redaction-pipeline'
export * from './prompt-window'
export * from './repository'
export * from './request-secret'
export * from './secret-mcp-tools'
export * from './types'
export * from './vault-http-proxy'

const vaultLog = createLogger('secret-vault')
export const SECRET_VAULT_SETTINGS_KEY = 'secret-vault-settings.json'

interface PersistedVaultFlags {
  killSwitchActive: boolean
}

export interface SecretVaultCallContext {
  caller: SecretVaultCaller
  signal?: AbortSignal
}

export interface SecretVaultServiceOptions {
  cryptoStore: SecretVaultCryptoStore
  repository: SecretVaultRepository
  promptCoordinator: SecretPromptCoordinator
  clock?: SecretVaultClock
  isEnabled?: () => boolean
  initialKillSwitchActive?: boolean
  onKillSwitchChanged?: (active: boolean) => Promise<void> | void
  getBridgeInfo?: () => { running: boolean; endpoint: string | null }
  runCommand?: typeof runBlindCommand
  writeEnvFile?: typeof writeVaultEnvFile
  validateEnvTarget?: typeof validateEnvWriteTarget
}

function toEntryView(record: SecretVaultEntryRecord): SecretVaultEntryView {
  return {
    id: record.id,
    keyName: record.keyName,
    label: record.label,
    sensitivity: record.sensitivity,
    approvalPolicy: record.approvalPolicy,
    leaseTtlSeconds: record.leaseTtlSeconds,
    storageBackend: record.storageBackend,
    hasValue: true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastUsedAt: record.lastUsedAt
  }
}

function validateBindingsRecord(raw: unknown): Array<[string, string]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'Bindings must be an object mapping env/key names to Vault key names'
    )
  }
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length === 0 || entries.length > VAULT_MAX_BINDINGS) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      `Bindings must contain 1 to ${VAULT_MAX_BINDINGS} entries`
    )
  }
  return entries.map(([targetName, vaultKey]) => [
    assertValidVaultKeyName(targetName),
    assertValidVaultKeyName(vaultKey)
  ])
}

/**
 * Core Secret Vault Broker service.
 *
 * Security invariants enforced here:
 * - Zero plaintext ever returned by `list`, `ensure`, `run`, `writeEnv`, or UI metadata queries.
 * - Completely independent of `tool-gateway` `mode: 'full'` — never bypasses Vault policy gates.
 * - Global Kill-Switch rejects all new calls, cancels queued/active prompts, clears leases, and zeroes memory.
 * - Beta flag (`betaFeatures.secretVault`) gates all external/MCP/CLI operations fail-closed.
 */
export class SecretVaultService {
  private readonly cryptoStore: SecretVaultCryptoStore
  private readonly repository: SecretVaultRepository
  private readonly promptCoordinator: SecretPromptCoordinator
  private readonly clock: SecretVaultClock
  private readonly isEnabledFn: () => boolean
  private readonly onKillSwitchChanged?: (active: boolean) => Promise<void> | void
  private readonly getBridgeInfo: () => { running: boolean; endpoint: string | null }
  private readonly runCommandFn: typeof runBlindCommand
  private readonly writeEnvFileFn: typeof writeVaultEnvFile
  private readonly validateEnvTargetFn: typeof validateEnvWriteTarget
  private killSwitchActive: boolean
  /** Active approval leases: `keyName -> expiresAt (epoch ms)`. Strict `<` expiry boundary. */
  private readonly leases = new Map<string, number>()

  constructor(options: SecretVaultServiceOptions) {
    this.cryptoStore = options.cryptoStore
    this.repository = options.repository
    this.promptCoordinator = options.promptCoordinator
    this.clock = options.clock ?? systemVaultClock
    this.isEnabledFn = options.isEnabled ?? (() => true)
    this.killSwitchActive = options.initialKillSwitchActive === true
    this.onKillSwitchChanged = options.onKillSwitchChanged
    this.getBridgeInfo = options.getBridgeInfo ?? (() => ({ running: false, endpoint: null }))
    this.runCommandFn = options.runCommand ?? runBlindCommand
    this.writeEnvFileFn = options.writeEnvFile ?? writeVaultEnvFile
    this.validateEnvTargetFn = options.validateEnvTarget ?? validateEnvWriteTarget
  }

  isEnabled(): boolean {
    return this.isEnabledFn() === true
  }

  isKillSwitchActive(): boolean {
    return this.killSwitchActive
  }

  /** Restores persisted kill-switch state at boot without writing a synthetic audit log. */
  hydrateKillSwitch(active: boolean): void {
    this.killSwitchActive = active === true
    if (this.killSwitchActive) {
      this.promptCoordinator.cancelAll(SecretVaultErrorCode.KillSwitchActive)
      this.clearLeases()
      this.cryptoStore.zeroAllMemory()
    }
  }

  hasActiveLease(keyName: string): boolean {
    const expiresAt = this.leases.get(keyName)
    if (expiresAt === undefined) return false
    if (this.clock.now() < expiresAt) {
      return true
    }
    this.leases.delete(keyName)
    return false
  }

  private grantLease(keyName: string, ttlSeconds: number): void {
    if (ttlSeconds <= 0) return
    this.leases.set(keyName, this.clock.now() + ttlSeconds * 1000)
  }

  private clearLeases(): void {
    this.leases.clear()
  }

  private assertOperational(
    caller: SecretVaultCaller,
    action: SecretVaultAuditAction,
    keyNames: string[],
    callId: string,
    startedAt: number
  ): void {
    if (!this.isEnabled()) {
      void this.recordAuditSafe({
        callId,
        caller,
        action,
        keyNames,
        decision: 'blocked',
        status: 'error',
        errorCode: SecretVaultErrorCode.Disabled,
        startedAt
      })
      throw new SecretVaultError(
        SecretVaultErrorCode.Disabled,
        'Secret Vault is disabled. Enable it in Settings > Experimental features.'
      )
    }
    if (this.killSwitchActive) {
      void this.recordAuditSafe({
        callId,
        caller,
        action,
        keyNames,
        decision: 'kill_switch',
        status: 'error',
        errorCode: SecretVaultErrorCode.KillSwitchActive,
        startedAt
      })
      throw new SecretVaultError(
        SecretVaultErrorCode.KillSwitchActive,
        'Secret Vault global Kill-Switch is active; all operations are blocked.'
      )
    }
  }

  private async recordAuditSafe(params: {
    callId: string
    caller: SecretVaultCaller
    action: SecretVaultAuditAction
    keyNames: string[]
    decision: SecretVaultAuditDecision
    status: 'success' | 'error'
    errorCode: string | null
    startedAt: number
  }): Promise<void> {
    try {
      await this.repository.appendAuditLog({
        id: randomUUID(),
        callId: params.callId,
        caller: params.caller,
        action: params.action,
        keyNames: [...params.keyNames],
        decision: params.decision,
        status: params.status,
        errorCode: params.errorCode,
        durationMs: Math.max(0, this.clock.now() - params.startedAt),
        createdAt: this.clock.now()
      })
    } catch {
      // Audit sink failure must never expose secret material or crash callers.
    }
  }

  /**
   * Authorizes access to a persisted entry strictly under Secret Vault's own policy
   * (`always_ask`, `touch_id`, or `lease`). Intentionally ignores `tool-gateway` mode.
   */
  private async authorizeEntryAccess(params: {
    entry: SecretVaultEntryRecord
    caller: SecretVaultCaller
    action: SecretVaultAuditAction
    reason: string
    argv?: string[]
    cwd?: string
    targetEnvPath?: string
    forceExplicitPrompt?: boolean
    signal?: AbortSignal
  }): Promise<void> {
    const { entry } = params

    // Locked tier requires the master passphrase KEK to be unlocked in memory first.
    if (entry.sensitivity === 'locked' && !this.cryptoStore.isMasterUnlocked()) {
      throw new SecretVaultError(
        SecretVaultErrorCode.MasterLocked,
        `Secret "${entry.keyName}" is locked; unlock the Vault master passphrase first.`
      )
    }

    // Active lease can satisfy `lease` policy for non-forced actions (e.g. `run`),
    // while `write_env` always confirms disk writes explicitly.
    if (
      !params.forceExplicitPrompt &&
      entry.approvalPolicy === 'lease' &&
      this.hasActiveLease(entry.keyName)
    ) {
      return
    }

    let biometricFallbackReason: string | undefined
    if (entry.approvalPolicy === 'touch_id' && !params.forceExplicitPrompt) {
      try {
        const verified = await this.promptCoordinator.verifyTouchId(
          `Authorize ${params.caller} to use ${entry.keyName} for ${params.action}`
        )
        if (!verified) {
          throw new SecretVaultError(
            SecretVaultErrorCode.UserDenied,
            `Touch ID authorization declined for ${entry.keyName}`
          )
        }
        return
      } catch (error) {
        if (isSecretVaultError(error) && error.code === SecretVaultErrorCode.BiometricUnsupported) {
          // Explicit downgrade to manual confirmation window — NEVER silent approve.
          biometricFallbackReason =
            'Touch ID is unavailable on this platform; manual confirmation is required.'
        } else {
          throw error
        }
      }
    }

    const response = await this.promptCoordinator.request(
      {
        mode: 'approve',
        hostFacts: {
          caller: params.caller,
          action: params.action,
          keyNames: [entry.keyName],
          argv: params.argv,
          cwd: params.cwd,
          targetEnvPath: params.targetEnvPath
        },
        callerDeclaredReason: params.reason,
        biometricFallbackReason
      },
      params.signal
    )

    if (!response.approved) {
      throw new SecretVaultError(
        SecretVaultErrorCode.UserDenied,
        `User denied Vault access for ${entry.keyName}`
      )
    }

    if (entry.approvalPolicy === 'lease' && entry.leaseTtlSeconds > 0) {
      this.grantLease(entry.keyName, entry.leaseTtlSeconds)
    }
  }

  /**
   * 1. `vault.list`: metadata-only listing (ZERO secret values).
   */
  async list(ctx: SecretVaultCallContext): Promise<VaultListOutput> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    this.assertOperational(ctx.caller, 'list', [], callId, startedAt)

    const entries = await this.repository.listAllEntries()
    await this.recordAuditSafe({
      callId,
      caller: ctx.caller,
      action: 'list',
      keyNames: entries.map((e) => e.keyName),
      decision: 'approved',
      status: 'success',
      errorCode: null,
      startedAt
    })

    return {
      killSwitchActive: this.killSwitchActive,
      locked: !this.cryptoStore.isMasterUnlocked(),
      entries: entries.map((entry) => ({
        keyName: entry.keyName,
        label: entry.label,
        sensitivity: entry.sensitivity,
        approvalPolicy: entry.approvalPolicy,
        lastUsedAt: entry.lastUsedAt
      }))
    }
  }

  /**
   * 2. `vault.ensure`: checks readiness for 1..8 keys and invokes JIT prompt for missing ones.
   * Returns only state (`ready` | `ephemeral_ready` | `denied` | `timeout` | `unavailable`).
   */
  async ensure(input: VaultEnsureInput, ctx: SecretVaultCallContext): Promise<VaultEnsureOutput> {
    const callId = randomUUID()
    const startedAt = this.clock.now()

    if (
      !input ||
      !Array.isArray(input.keys) ||
      input.keys.length === 0 ||
      input.keys.length > VAULT_MAX_ENSURE_KEYS
    ) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        `keys must be a non-empty array of 1 to ${VAULT_MAX_ENSURE_KEYS} entries`
      )
    }

    const normalizedRequests = input.keys.map((item) => {
      const keyName = assertValidVaultKeyName(item?.keyName)
      const reason = normalizeVaultReason(item?.reason)
      const hint =
        typeof item?.hint === 'string' && item.hint.trim()
          ? item.hint.trim().slice(0, VAULT_MAX_HINT_LENGTH)
          : undefined
      return { keyName, reason, hint }
    })

    const keyNames = normalizedRequests.map((item) => item.keyName)
    this.assertOperational(ctx.caller, 'ensure', keyNames, callId, startedAt)

    const results: VaultEnsureKeyResult[] = []
    let hadFailure: { decision: SecretVaultAuditDecision; errorCode: string } | null = null

    for (const item of normalizedRequests) {
      const persisted = await this.repository.getEntryByKeyName(item.keyName)
      if (persisted) {
        if (persisted.sensitivity === 'locked' && !this.cryptoStore.isMasterUnlocked()) {
          hadFailure ??= {
            decision: 'blocked',
            errorCode: SecretVaultErrorCode.MasterLocked
          }
          results.push({ keyName: item.keyName, state: 'unavailable' })
          continue
        }
        results.push({ keyName: item.keyName, state: 'ready' })
        continue
      }

      const ephemeral = this.cryptoStore.hasEphemeral(item.keyName)
      if (ephemeral.present) {
        results.push({
          keyName: item.keyName,
          state: 'ephemeral_ready',
          expiresAt: ephemeral.expiresAt
        })
        continue
      }

      try {
        const promptResult = await this.promptCoordinator.request(
          {
            mode: 'collect',
            hostFacts: {
              caller: ctx.caller,
              action: 'ensure',
              keyNames: [item.keyName],
              hint: item.hint
            },
            callerDeclaredReason: item.reason
          },
          ctx.signal
        )

        if (!promptResult.approved || !promptResult.secretValue) {
          hadFailure ??= { decision: 'denied', errorCode: SecretVaultErrorCode.UserDenied }
          results.push({ keyName: item.keyName, state: 'denied' })
          continue
        }

        if (promptResult.storageMode === 'persist') {
          const sensitivity =
            promptResult.sensitivity === 'locked' && this.cryptoStore.isMasterUnlocked()
              ? 'locked'
              : 'standard'
          await this.upsertEntryInternal({
            keyName: item.keyName,
            label: promptResult.label ?? item.keyName,
            value: promptResult.secretValue,
            sensitivity,
            approvalPolicy: 'always_ask',
            leaseTtlSeconds: 0
          })
          results.push({ keyName: item.keyName, state: 'ready' })
        } else {
          const expiresAt = this.cryptoStore.setEphemeral(item.keyName, promptResult.secretValue)
          results.push({ keyName: item.keyName, state: 'ephemeral_ready', expiresAt })
        }
      } catch (error) {
        if (isSecretVaultError(error)) {
          if (error.code === SecretVaultErrorCode.KillSwitchActive) {
            await this.recordAuditSafe({
              callId,
              caller: ctx.caller,
              action: 'ensure',
              keyNames,
              decision: 'kill_switch',
              status: 'error',
              errorCode: error.code,
              startedAt
            })
            throw error
          }
          if (error.code === SecretVaultErrorCode.PromptTimeout) {
            hadFailure ??= { decision: 'timeout', errorCode: error.code }
            results.push({ keyName: item.keyName, state: 'timeout' })
            continue
          }
          if (error.code === SecretVaultErrorCode.UserDenied) {
            hadFailure ??= { decision: 'denied', errorCode: error.code }
            results.push({ keyName: item.keyName, state: 'denied' })
            continue
          }
          hadFailure ??= { decision: 'blocked', errorCode: error.code }
          results.push({ keyName: item.keyName, state: 'unavailable' })
          continue
        }
        hadFailure ??= {
          decision: 'blocked',
          errorCode: SecretVaultErrorCode.PromptUnavailable
        }
        results.push({ keyName: item.keyName, state: 'unavailable' })
      }
    }

    await this.recordAuditSafe({
      callId,
      caller: ctx.caller,
      action: 'ensure',
      keyNames,
      decision: hadFailure ? hadFailure.decision : 'approved',
      status: hadFailure ? 'error' : 'success',
      errorCode: hadFailure ? hadFailure.errorCode : null,
      startedAt
    })

    return { results }
  }

  /**
   * 3. `vault.run`: resolves bindings, enforces Vault policy, executes with `shell: false`,
   * and returns stream-redacted + 64 KiB truncated stdout/stderr.
   */
  async run(input: VaultRunInput, ctx: SecretVaultCallContext): Promise<VaultRunOutput> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    const reason = normalizeVaultReason(input?.reason)
    const bindings = validateBindingsRecord(input?.bindings)
    const vaultKeyNames = Array.from(new Set(bindings.map(([, vaultKey]) => vaultKey)))

    this.assertOperational(ctx.caller, 'run', vaultKeyNames, callId, startedAt)

    const resolvedValuesByVaultKey = new Map<string, string>()
    const persistedKeysUsed: string[] = []

    try {
      // Validate command argv/cwd up front BEFORE any prompt, lease grant, or ephemeral consumption.
      const validatedCommand = validateBlindCommandInput(input?.argv, input?.cwd)

      for (const vaultKey of vaultKeyNames) {
        const persisted = await this.repository.getEntryByKeyName(vaultKey)
        if (persisted) {
          await this.authorizeEntryAccess({
            entry: persisted,
            caller: ctx.caller,
            action: 'run',
            reason,
            argv: validatedCommand.argv,
            cwd: validatedCommand.cwd,
            signal: ctx.signal
          })
          const plaintext = await this.cryptoStore.readPersistedSecret(
            persisted.id,
            persisted.sensitivity
          )
          if (plaintext === null) {
            throw new SecretVaultError(
              SecretVaultErrorCode.SecretMissing,
              `Stored ciphertext for "${vaultKey}" is missing`
            )
          }
          resolvedValuesByVaultKey.set(vaultKey, plaintext)
          persistedKeysUsed.push(vaultKey)
          continue
        }

        const ephemeralCheck = this.cryptoStore.hasEphemeral(vaultKey)
        if (!ephemeralCheck.present) {
          throw new SecretVaultError(
            SecretVaultErrorCode.SecretMissing,
            `Secret "${vaultKey}" is not ready; run vault.ensure first`
          )
        }

        // Even for ephemeral secrets, confirm execution of the exact command argv.
        const confirm = await this.promptCoordinator.request(
          {
            mode: 'approve',
            hostFacts: {
              caller: ctx.caller,
              action: 'run',
              keyNames: [vaultKey],
              argv: validatedCommand.argv,
              cwd: validatedCommand.cwd
            },
            callerDeclaredReason: reason
          },
          ctx.signal
        )
        if (!confirm.approved) {
          throw new SecretVaultError(
            SecretVaultErrorCode.UserDenied,
            `User denied command execution with ephemeral secret ${vaultKey}`
          )
        }

        const ephemeralValue = this.cryptoStore.consumeEphemeral(vaultKey)
        if (ephemeralValue === null) {
          throw new SecretVaultError(
            SecretVaultErrorCode.SecretMissing,
            `Ephemeral secret "${vaultKey}" expired before execution`
          )
        }
        resolvedValuesByVaultKey.set(vaultKey, ephemeralValue)
      }

      const resolvedBindings: Record<string, string> = {}
      for (const [envName, vaultKey] of bindings) {
        resolvedBindings[envName] = resolvedValuesByVaultKey.get(vaultKey)!
      }

      const output = await this.runCommandFn({
        argv: validatedCommand.argv,
        cwd: validatedCommand.cwd,
        resolvedBindings,
        timeoutMs: input.timeoutMs,
        signal: ctx.signal
      })

      const usedAt = this.clock.now()
      for (const keyName of persistedKeysUsed) {
        await this.repository.touchLastUsed(keyName, usedAt).catch(() => undefined)
      }

      await this.recordAuditSafe({
        callId,
        caller: ctx.caller,
        action: 'run',
        keyNames: vaultKeyNames,
        decision: 'approved',
        status: output.timedOut ? 'error' : 'success',
        errorCode: output.timedOut ? SecretVaultErrorCode.ExecTimeout : null,
        startedAt
      })

      return output
    } catch (error) {
      const code = isSecretVaultError(error) ? error.code : SecretVaultErrorCode.StorageError
      const decision: SecretVaultAuditDecision =
        code === SecretVaultErrorCode.UserDenied
          ? 'denied'
          : code === SecretVaultErrorCode.PromptTimeout
            ? 'timeout'
            : code === SecretVaultErrorCode.KillSwitchActive
              ? 'kill_switch'
              : 'blocked'
      await this.recordAuditSafe({
        callId,
        caller: ctx.caller,
        action: 'run',
        keyNames: vaultKeyNames,
        decision,
        status: 'error',
        errorCode: code,
        startedAt
      })
      throw error
    }
  }

  /**
   * 4. `vault.write_env`: validates workspace containment + `.gitignore` coverage,
   * confirms disk write with the user, and atomically writes `0600` `.env` keys.
   */
  async writeEnv(
    input: VaultWriteEnvInput,
    ctx: SecretVaultCallContext
  ): Promise<VaultWriteEnvOutput> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    const reason = normalizeVaultReason(input?.reason)
    const bindings = validateBindingsRecord(input?.bindings)
    const vaultKeyNames = Array.from(new Set(bindings.map(([, vaultKey]) => vaultKey)))

    this.assertOperational(ctx.caller, 'write_env', vaultKeyNames, callId, startedAt)

    const ensureMissing = input.ensureMissing !== false
    const persistedKeysUsed: string[] = []
    const skippedKeys: string[] = []

    try {
      // Fail closed on path traversal, forbidden filenames, or unignored Git targets BEFORE prompting.
      const { canonicalTargetPath } = await this.validateEnvTargetFn({
        filePath: input.filePath,
        workspaceRoot: input.workspaceRoot
      })

      const resolvedByVaultKey = new Map<string, string>()

      for (const vaultKey of vaultKeyNames) {
        const persisted = await this.repository.getEntryByKeyName(vaultKey)
        if (persisted) {
          await this.authorizeEntryAccess({
            entry: persisted,
            caller: ctx.caller,
            action: 'write_env',
            reason,
            targetEnvPath: canonicalTargetPath,
            // Disk write ALWAYS requires explicit confirmation even if entry has a lease.
            forceExplicitPrompt: true,
            signal: ctx.signal
          })
          const plaintext = await this.cryptoStore.readPersistedSecret(
            persisted.id,
            persisted.sensitivity
          )
          if (plaintext === null) {
            throw new SecretVaultError(
              SecretVaultErrorCode.SecretMissing,
              `Stored ciphertext for "${vaultKey}" is missing`
            )
          }
          resolvedByVaultKey.set(vaultKey, plaintext)
          persistedKeysUsed.push(vaultKey)
          continue
        }

        const ephemeralCheck = this.cryptoStore.hasEphemeral(vaultKey)
        if (ephemeralCheck.present) {
          const confirm = await this.promptCoordinator.request(
            {
              mode: 'approve',
              hostFacts: {
                caller: ctx.caller,
                action: 'write_env',
                keyNames: [vaultKey],
                targetEnvPath: canonicalTargetPath
              },
              callerDeclaredReason: reason
            },
            ctx.signal
          )
          if (!confirm.approved) {
            throw new SecretVaultError(
              SecretVaultErrorCode.UserDenied,
              `User denied writing ${vaultKey} to .env`
            )
          }
          const value = this.cryptoStore.consumeEphemeral(vaultKey)
          if (value === null) {
            throw new SecretVaultError(
              SecretVaultErrorCode.SecretMissing,
              `Ephemeral secret "${vaultKey}" expired before write`
            )
          }
          resolvedByVaultKey.set(vaultKey, value)
          continue
        }

        if (!ensureMissing) {
          // Leave unresolved so the binding-projection pass records each skipped envKey once.
          continue
        }

        const collected = await this.promptCoordinator.request(
          {
            mode: 'collect',
            hostFacts: {
              caller: ctx.caller,
              action: 'write_env',
              keyNames: [vaultKey],
              targetEnvPath: canonicalTargetPath
            },
            callerDeclaredReason: reason
          },
          ctx.signal
        )
        if (!collected.approved || !collected.secretValue) {
          throw new SecretVaultError(
            SecretVaultErrorCode.UserDenied,
            `User denied providing ${vaultKey} for .env write`
          )
        }
        if (collected.storageMode === 'persist') {
          const sensitivity =
            collected.sensitivity === 'locked' && this.cryptoStore.isMasterUnlocked()
              ? 'locked'
              : 'standard'
          await this.upsertEntryInternal({
            keyName: vaultKey,
            label: collected.label ?? vaultKey,
            value: collected.secretValue,
            sensitivity,
            approvalPolicy: 'always_ask',
            leaseTtlSeconds: 0
          })
          persistedKeysUsed.push(vaultKey)
        }
        resolvedByVaultKey.set(vaultKey, collected.secretValue)
      }

      const resolvedBindings: Record<string, string> = {}
      for (const [envKey, vaultKey] of bindings) {
        const value = resolvedByVaultKey.get(vaultKey)
        if (value === undefined) {
          if (!skippedKeys.includes(envKey)) skippedKeys.push(envKey)
          continue
        }
        resolvedBindings[envKey] = value
      }

      if (Object.keys(resolvedBindings).length === 0) {
        await this.recordAuditSafe({
          callId,
          caller: ctx.caller,
          action: 'write_env',
          keyNames: vaultKeyNames,
          decision: 'blocked',
          status: 'error',
          errorCode: SecretVaultErrorCode.SecretMissing,
          startedAt
        })
        throw new SecretVaultError(
          SecretVaultErrorCode.SecretMissing,
          'No bound secrets were available to write'
        )
      }

      const writeResult = await this.writeEnvFileFn({
        filePath: canonicalTargetPath,
        workspaceRoot: input.workspaceRoot,
        resolvedBindings
      })

      const usedAt = this.clock.now()
      for (const keyName of persistedKeysUsed) {
        await this.repository.touchLastUsed(keyName, usedAt).catch(() => undefined)
      }

      await this.recordAuditSafe({
        callId,
        caller: ctx.caller,
        action: 'write_env',
        keyNames: vaultKeyNames,
        decision: 'approved',
        status: 'success',
        errorCode: null,
        startedAt
      })

      return {
        filePath: writeResult.filePath,
        writtenKeys: writeResult.writtenKeys,
        skippedKeys
      }
    } catch (error) {
      const code = isSecretVaultError(error) ? error.code : SecretVaultErrorCode.StorageError
      const decision: SecretVaultAuditDecision =
        code === SecretVaultErrorCode.UserDenied
          ? 'denied'
          : code === SecretVaultErrorCode.PromptTimeout
            ? 'timeout'
            : code === SecretVaultErrorCode.KillSwitchActive
              ? 'kill_switch'
              : 'blocked'
      await this.recordAuditSafe({
        callId,
        caller: ctx.caller,
        action: 'write_env',
        keyNames: vaultKeyNames,
        decision,
        status: 'error',
        errorCode: code,
        startedAt
      })
      throw error
    }
  }

  // --- Host-only Settings / Admin APIs (Zero-Plaintext) ---

  async getUiState(): Promise<SecretVaultUiState> {
    const [totalEntries, totalAuditLogs, masterPassphraseConfigured] = await Promise.all([
      this.repository.countEntries().catch(() => 0),
      this.repository.countAuditLogs().catch(() => 0),
      this.cryptoStore.isMasterPassphraseConfigured()
    ])
    const bridge = this.getBridgeInfo()
    return {
      enabled: this.isEnabled(),
      killSwitchActive: this.killSwitchActive,
      locked: !this.cryptoStore.isMasterUnlocked(),
      masterPassphraseConfigured,
      bridgeRunning: bridge.running,
      bridgeEndpoint: bridge.endpoint,
      totalEntries,
      totalAuditLogs,
      touchIdAvailable: this.promptCoordinator.isTouchIdAvailable()
    }
  }

  async listEntriesPage(request: SecretVaultPageRequest): Promise<SecretVaultEntriesPage> {
    const page = await this.repository.listEntriesPage(request.page, request.pageSize)
    return {
      items: page.items.map(toEntryView),
      total: page.total,
      page: page.page,
      pageSize: page.pageSize
    }
  }

  async listAuditLogsPage(request: SecretVaultPageRequest): Promise<SecretVaultAuditLogsPage> {
    return await this.repository.listAuditLogsPage(request.page, request.pageSize)
  }

  private async upsertEntryInternal(
    request: SecretVaultUpsertRequest
  ): Promise<SecretVaultEntryView> {
    const keyName = assertValidVaultKeyName(request.keyName)
    if (
      !isValidSensitivity(request.sensitivity) ||
      !isValidApprovalPolicy(request.approvalPolicy)
    ) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        'Invalid sensitivity or approvalPolicy'
      )
    }

    const label = normalizeVaultLabel(request.label, keyName)
    const leaseTtlSeconds = normalizeVaultLeaseTtlSeconds(
      request.approvalPolicy,
      request.leaseTtlSeconds
    )
    const storageBackend =
      request.sensitivity === 'locked' ? 'local-secret+passphrase' : 'local-secret'
    const existing = await this.repository.getEntryByKeyName(keyName)
    const now = this.clock.now()
    const hasNewValue = typeof request.value === 'string' && request.value.length > 0

    if (!existing && !hasNewValue) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        'A non-empty secret value is required when creating a new entry'
      )
    }

    const entryId = existing?.id ?? randomUUID()
    const record: SecretVaultEntryRecord = {
      id: entryId,
      keyName,
      label,
      sensitivity: request.sensitivity,
      approvalPolicy: request.approvalPolicy,
      leaseTtlSeconds,
      storageBackend,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastUsedAt: existing?.lastUsedAt ?? null
    }

    if (hasNewValue) {
      await this.cryptoStore.writeEntryWithRollback({
        entryId,
        sensitivity: request.sensitivity,
        plaintext: request.value!,
        persistMetadata: () => this.repository.upsertEntry(record)
      })
    } else if (existing && existing.sensitivity !== request.sensitivity) {
      await this.cryptoStore.rewrapEntryWithRollback({
        entryId,
        fromSensitivity: existing.sensitivity,
        toSensitivity: request.sensitivity,
        persistMetadata: () => this.repository.upsertEntry(record)
      })
    } else {
      await this.repository.upsertEntry(record)
    }

    // Revoke any active lease whenever policy or value changes.
    this.leases.delete(keyName)
    return toEntryView(record)
  }

  async upsertEntry(request: SecretVaultUpsertRequest): Promise<SecretVaultUpsertResult> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    const keyLabel = typeof request?.keyName === 'string' ? request.keyName.trim() : ''
    try {
      const entry = await this.upsertEntryInternal(request)
      await this.recordAuditSafe({
        callId,
        caller: 'home-agent',
        action: 'admin',
        keyNames: [entry.keyName],
        decision: 'approved',
        status: 'success',
        errorCode: null,
        startedAt
      })
      return { ok: true, entry }
    } catch (error) {
      const code = isSecretVaultError(error) ? error.code : SecretVaultErrorCode.StorageError
      await this.recordAuditSafe({
        callId,
        caller: 'home-agent',
        action: 'admin',
        keyNames: keyLabel ? [keyLabel] : [],
        decision: 'blocked',
        status: 'error',
        errorCode: code,
        startedAt
      })
      return { ok: false, errorCode: code }
    }
  }

  async deleteEntry(keyNameRaw: string): Promise<SecretVaultDeleteResult> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    try {
      const keyName = assertValidVaultKeyName(keyNameRaw)
      const existing = await this.repository.getEntryByKeyName(keyName)
      if (!existing) {
        return { ok: false, errorCode: SecretVaultErrorCode.SecretMissing }
      }
      const deleted = await this.cryptoStore.deletePersistedSecret(existing.id)
      if (!deleted) {
        throw new SecretVaultError(
          SecretVaultErrorCode.StorageError,
          'Failed to remove encrypted secret payload'
        )
      }
      await this.repository.deleteEntry(keyName)
      this.leases.delete(keyName)
      this.cryptoStore.deleteEphemeral(keyName)

      await this.recordAuditSafe({
        callId,
        caller: 'home-agent',
        action: 'admin',
        keyNames: [keyName],
        decision: 'approved',
        status: 'success',
        errorCode: null,
        startedAt
      })
      return { ok: true }
    } catch (error) {
      const code = isSecretVaultError(error) ? error.code : SecretVaultErrorCode.StorageError
      return { ok: false, errorCode: code }
    }
  }

  async setKillSwitch(active: boolean): Promise<SecretVaultUiState> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    this.killSwitchActive = active === true
    if (this.killSwitchActive) {
      this.promptCoordinator.cancelAll(SecretVaultErrorCode.KillSwitchActive)
      this.clearLeases()
      this.cryptoStore.zeroAllMemory()
    }
    await this.onKillSwitchChanged?.(this.killSwitchActive)
    await this.recordAuditSafe({
      callId,
      caller: 'home-agent',
      action: 'admin',
      keyNames: [],
      decision: this.killSwitchActive ? 'kill_switch' : 'approved',
      status: 'success',
      errorCode: null,
      startedAt
    })
    return await this.getUiState()
  }

  async unlockMaster(passphrase: string): Promise<SecretVaultUnlockResult> {
    const callId = randomUUID()
    const startedAt = this.clock.now()
    try {
      await this.cryptoStore.unlockMaster(passphrase)
      await this.recordAuditSafe({
        callId,
        caller: 'home-agent',
        action: 'admin',
        keyNames: [],
        decision: 'approved',
        status: 'success',
        errorCode: null,
        startedAt
      })
      return { ok: true, state: await this.getUiState() }
    } catch (error) {
      const code = isSecretVaultError(error) ? error.code : SecretVaultErrorCode.PassphraseInvalid
      await this.recordAuditSafe({
        callId,
        caller: 'home-agent',
        action: 'admin',
        keyNames: [],
        decision: 'denied',
        status: 'error',
        errorCode: code,
        startedAt
      })
      return { ok: false, errorCode: code, state: await this.getUiState() }
    }
  }

  async lockMaster(): Promise<SecretVaultUiState> {
    this.cryptoStore.lockMaster()
    this.clearLeases()
    return await this.getUiState()
  }

  async clearAll(confirm: string): Promise<SecretVaultClearAllResult> {
    if (confirm !== 'clear-all-vault-data') {
      return {
        ok: false,
        clearedEntries: 0,
        clearedAuditLogs: 0,
        errorCode: SecretVaultErrorCode.InvalidInput
      }
    }

    this.promptCoordinator.cancelAll(SecretVaultErrorCode.UserDenied)
    this.clearLeases()
    this.cryptoStore.zeroAllMemory()

    const entries = await this.repository.listAllEntries()
    for (const entry of entries) {
      await this.cryptoStore.deletePersistedSecret(entry.id).catch(() => false)
    }
    await this.cryptoStore.clearMasterVerifier().catch(() => false)
    const clearedEntries = await this.repository.clearAllEntries()
    const clearedAuditLogs = await this.repository.clearAllAuditLogs()

    return {
      ok: true,
      clearedEntries,
      clearedAuditLogs
    }
  }

  dispose(): void {
    this.promptCoordinator.cancelAll(SecretVaultErrorCode.UserDenied)
    this.clearLeases()
    this.cryptoStore.zeroAllMemory()
  }
}

export function assertHostOwnedSecretVault(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[SecretVault] Plugin '${pluginId}' cannot access host Secret Vault controls`)
  }
}

export interface SecretVaultModuleDeps {
  resolveRootPath?: () => string
  promptPort?: SecretPromptPort
  clock?: SecretVaultClock
  timers?: PromptTimerApi
  startBridge?: (options: VaultBridgeServerOptions) => Promise<VaultBridgeServerHandle>
  descriptorPath?: string | null
  repository?: SecretVaultRepository
  isEnabled?: () => boolean
}

/**
 * CoreApp main-process module for Secret Vault Broker Phase 1.
 *
 * Zero startup blocking: registers host-only transport handlers synchronously in
 * `onInit()` and reconciles loopback bridge state lazily after storage readiness.
 */
export class SecretVaultModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('SecretVault')

  private readonly cryptoStore: SecretVaultCryptoStore
  private readonly repository: SecretVaultRepository
  private readonly promptCoordinator: SecretPromptCoordinator
  private readonly service: SecretVaultService
  private readonly startBridgeFn: (
    options: VaultBridgeServerOptions
  ) => Promise<VaultBridgeServerHandle>
  private readonly descriptorPath?: string | null
  private disposers: Array<() => void> = []
  private bridgeHandle: VaultBridgeServerHandle | null = null
  private bridgeStarting: Promise<void> | null = null
  private lockScreenListener: (() => void) | null = null
  private destroyed = false

  constructor(deps: SecretVaultModuleDeps = {}) {
    super(SecretVaultModule.key, { create: false })
    const resolveRoot = deps.resolveRootPath ?? (() => resolveRuntimeRootPath(app))
    this.cryptoStore = new SecretVaultCryptoStore({
      resolveRootPath: resolveRoot,
      clock: deps.clock
    })
    this.repository = deps.repository ?? new SecretVaultRepository()
    this.promptCoordinator = new SecretPromptCoordinator({
      port: deps.promptPort ?? createElectronSecretPromptPort(),
      timers: deps.timers
    })
    this.startBridgeFn = deps.startBridge ?? startVaultBridgeServer
    this.descriptorPath = deps.descriptorPath

    const isEnabled =
      deps.isEnabled ??
      (() => {
        try {
          const settings = getMainConfig(StorageList.APP_SETTING) as Record<string, unknown>
          return isBetaFeatureEnabled(settings, 'secretVault')
        } catch {
          return false
        }
      })

    this.service = new SecretVaultService({
      cryptoStore: this.cryptoStore,
      repository: this.repository,
      promptCoordinator: this.promptCoordinator,
      clock: deps.clock,
      isEnabled,
      getBridgeInfo: () => ({
        running: this.bridgeHandle !== null,
        endpoint: this.bridgeHandle?.url ?? null
      }),
      onKillSwitchChanged: async (active) => {
        try {
          await waitForMainStorageReady()
          await useMainStorage().saveConfigDurable(
            SECRET_VAULT_SETTINGS_KEY,
            {
              killSwitchActive: active
            } satisfies PersistedVaultFlags,
            { force: true }
          )
        } catch {
          vaultLog.warn('Failed to persist Secret Vault kill-switch state')
        }
      }
    })
  }

  getService(): SecretVaultService {
    return this.service
  }

  isBetaEnabled(): boolean {
    return this.service.isEnabled()
  }

  private async ensureBridgeStarted(): Promise<void> {
    if (this.destroyed) return
    if (this.bridgeHandle || this.bridgeStarting) {
      await this.bridgeStarting
      return
    }
    this.bridgeStarting = (async () => {
      try {
        const handle = await this.startBridgeFn({
          port: 0,
          descriptorPath: this.descriptorPath,
          handlers: {
            list: (signal) => this.service.list({ caller: 'cli', signal }),
            ensure: (input, signal) => this.service.ensure(input, { caller: 'cli', signal }),
            run: (input, signal) => this.service.run(input, { caller: 'cli', signal }),
            writeEnv: (input, signal) => this.service.writeEnv(input, { caller: 'cli', signal })
          },
          onLog: (message) => vaultLog.info(message)
        })
        if (this.destroyed) {
          await handle.close().catch(() => undefined)
          return
        }
        this.bridgeHandle = handle
      } catch (error) {
        vaultLog.warn('Failed to start Secret Vault CLI bridge', {
          error: error instanceof Error ? error.message : String(error)
        })
      } finally {
        this.bridgeStarting = null
      }
    })()
    await this.bridgeStarting
  }

  private async stopBridge(): Promise<void> {
    if (this.bridgeStarting) {
      await this.bridgeStarting.catch(() => undefined)
    }
    const handle = this.bridgeHandle
    this.bridgeHandle = null
    if (handle) {
      await handle.close().catch(() => undefined)
    }
  }

  private async syncRuntimeWithBetaFlag(): Promise<void> {
    if (this.destroyed) return
    if (this.service.isEnabled()) {
      await this.ensureBridgeStarted()
    } else {
      this.cryptoStore.zeroAllMemory()
      await this.stopBridge()
    }
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.destroyed = false
    const runtime = resolveMainRuntime(ctx, 'SecretVaultModule.onInit')
    const transport = runtime.transport as unknown as {
      on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
    }

    this.disposers.push(
      transport.on(SecretVaultEvents.getState, (async (_payload: void, context: HandlerContext) => {
        assertHostOwnedSecretVault(context)
        return await this.service.getUiState()
      }) as never),

      transport.on(SecretVaultEvents.listEntries, (async (
        payload: SecretVaultPageRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.listEntriesPage(payload)
      }) as never),

      transport.on(SecretVaultEvents.upsertEntry, (async (
        payload: SecretVaultUpsertRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.upsertEntry(payload)
      }) as never),

      transport.on(SecretVaultEvents.deleteEntry, (async (
        payload: { keyName: string },
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.deleteEntry(payload?.keyName)
      }) as never),

      transport.on(SecretVaultEvents.listAuditLogs, (async (
        payload: SecretVaultPageRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.listAuditLogsPage(payload)
      }) as never),

      transport.on(SecretVaultEvents.setKillSwitch, (async (
        payload: { active: boolean },
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.setKillSwitch(payload?.active === true)
      }) as never),

      transport.on(SecretVaultEvents.unlockMaster, (async (
        payload: { passphrase: string },
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.unlockMaster(payload?.passphrase)
      }) as never),

      transport.on(SecretVaultEvents.lockMaster, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.lockMaster()
      }) as never),

      transport.on(SecretVaultEvents.clearAll, (async (
        payload: { confirm: 'clear-all-vault-data' },
        context: HandlerContext
      ) => {
        assertHostOwnedSecretVault(context)
        return await this.service.clearAll(payload?.confirm)
      }) as never)
    )

    // Auto-lock master KEK on OS screen lock (never keeps KEK across screen lock).
    try {
      if (typeof powerMonitor?.on === 'function') {
        this.lockScreenListener = () => {
          void this.service.lockMaster()
        }
        powerMonitor.on('lock-screen', this.lockScreenListener)
      }
    } catch {
      // Non-Electron test environments may not expose powerMonitor.
    }

    // Non-blocking background sync after storage readiness (zero startup critical-path await).
    void waitForMainStorageReady()
      .then(async () => {
        if (this.destroyed) return
        const persistedFlags = useMainStorage().getConfig(SECRET_VAULT_SETTINGS_KEY) as
          | Partial<PersistedVaultFlags>
          | undefined
        if (persistedFlags?.killSwitchActive === true && !this.service.isKillSwitchActive()) {
          this.service.hydrateKillSwitch(true)
        }
        const unsubscribe = subscribeMainConfig(StorageList.APP_SETTING, () => {
          if (this.destroyed) return
          void this.syncRuntimeWithBetaFlag()
        })
        if (this.destroyed) {
          if (typeof unsubscribe === 'function') {
            unsubscribe()
          }
          return
        }
        if (typeof unsubscribe === 'function') {
          this.disposers.push(unsubscribe)
        }
        await this.syncRuntimeWithBetaFlag()
      })
      .catch(() => {
        // Storage unavailable during test/minimal boot: leave bridge stopped fail-closed.
      })

    vaultLog.info('SecretVaultModule initialized (host-only, beta-gated, zero startup blocking)')
  }

  async onDestroy(): Promise<void> {
    this.destroyed = true
    if (this.lockScreenListener && typeof powerMonitor?.removeListener === 'function') {
      powerMonitor.removeListener('lock-screen', this.lockScreenListener)
      this.lockScreenListener = null
    }
    for (const dispose of this.disposers) {
      dispose()
    }
    this.disposers = []
    this.service.dispose()
    await this.stopBridge()
  }
}

export const secretVaultModule = new SecretVaultModule()
