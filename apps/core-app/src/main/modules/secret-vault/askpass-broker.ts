import process from 'node:process'
import {
  osAdapterDegraded,
  osAdapterUnsupported,
  withOSAdapterResult,
  type OSAdapterResult
} from '@talex-touch/utils/electron/env-tool'
import {
  SecretVaultError,
  SecretVaultErrorCode,
  type SecretVaultCaller,
  type SecretVaultSensitivity
} from './types'

export type AskpassProtocol = 'sudo' | 'ssh' | 'git'

export interface AskpassRequest {
  readonly protocol: AskpassProtocol
  readonly parentPid: number
  readonly parentCommandSummary: string
  readonly promptText: string
  readonly keyName?: string
  readonly caller?: SecretVaultCaller
}

export interface AskpassResponse {
  readonly approved: boolean
  /** Single-use secret written exclusively to local askpass stdout pipe (never MCP/logs). */
  readonly secret: string
  readonly authMethod: 'touch_id' | 'windows_hello' | 'linux_polkit' | 'prompt_window'
  readonly keyName: string
}

export interface CrossOsBiometricPort {
  readonly promptDarwinTouchId?: (reason: string) => Promise<boolean>
  readonly promptWindowsHello?: (reason: string) => Promise<boolean>
  readonly promptLinuxPolkit?: (reason: string) => Promise<boolean>
}

export interface AskpassBrokerDeps {
  readonly isEnabled?: () => boolean
  readonly isKillSwitchActive?: () => boolean
  readonly getStoredEntryMeta?: (keyName: string) => Promise<{
    sensitivity: SecretVaultSensitivity
    approvalPolicy: 'always_ask' | 'touch_id' | 'lease'
  } | null>
  readonly resolveLockedSecret?: (keyName: string) => Promise<string | null>
  readonly promptHumanFallback: (input: {
    protocol: AskpassProtocol
    parentPid: number
    parentCommandSummary: string
    promptText: string
    keyName: string
    collectMissing: boolean
    biometricFallbackReason?: string
  }) => Promise<{ approved: boolean; collectedSecret?: string }>
  readonly biometrics?: CrossOsBiometricPort
  readonly platform?: NodeJS.Platform
}

const VALID_PROTOCOLS = new Set<AskpassProtocol>(['sudo', 'ssh', 'git'])
const DEFAULT_KEY_BY_PROTOCOL: Record<AskpassProtocol, string> = {
  sudo: 'ASKPASS_SUDO_PASSWORD',
  ssh: 'ASKPASS_SSH_PASSPHRASE',
  git: 'ASKPASS_GIT_CREDENTIAL'
}

/**
 * Evaluates OS-native biometric / human authentication availability via `withOSAdapterResult`
 * across macOS (Touch ID), Windows (Windows Hello), and Linux (polkit), always returning a
 * typed tri-state outcome and failing closed rather than silently approving (`L105`).
 */
export async function attemptOsBiometricVerification(
  reason: string,
  port?: CrossOsBiometricPort,
  platformOverride?: NodeJS.Platform
): Promise<
  OSAdapterResult<{ verified: boolean; method: 'touch_id' | 'windows_hello' | 'linux_polkit' }>
> {
  const effectivePlatform = platformOverride ?? process.platform

  const resolved = withOSAdapterResult<
    void,
    {
      method: 'touch_id' | 'windows_hello' | 'linux_polkit'
      run: (promptReason: string) => Promise<boolean>
    }
  >({
    platform: effectivePlatform,
    darwin: () =>
      port?.promptDarwinTouchId
        ? { method: 'touch_id', run: port.promptDarwinTouchId }
        : osAdapterUnsupported(
            'BIOMETRIC_ADAPTER_UNAVAILABLE',
            'Fallback to isolated Vault prompt confirmation window'
          ),
    win32: () =>
      port?.promptWindowsHello
        ? { method: 'windows_hello', run: port.promptWindowsHello }
        : osAdapterDegraded('WINDOWS_HELLO_UNAVAILABLE', {
            recovery: 'Fallback to isolated Vault prompt confirmation window'
          }),
    linux: () =>
      port?.promptLinuxPolkit
        ? { method: 'linux_polkit', run: port.promptLinuxPolkit }
        : osAdapterDegraded('LINUX_POLKIT_UNAVAILABLE', {
            recovery: 'Fallback to isolated Vault prompt confirmation window'
          }),
    unsupportedReasonCode: 'VAULT_BIOMETRIC_UNSUPPORTED',
    unsupportedRecovery: 'Use isolated Vault prompt confirmation window'
  })

  if (resolved.status === 'degraded') {
    return {
      status: 'degraded',
      platform: resolved.platform,
      reasonCode: resolved.reasonCode,
      ...(resolved.recovery !== undefined ? { recovery: resolved.recovery } : {})
    }
  }
  if (resolved.status === 'unsupported') {
    return {
      status: 'unsupported',
      platform: resolved.platform,
      reasonCode: resolved.reasonCode,
      ...(resolved.recovery !== undefined ? { recovery: resolved.recovery } : {})
    }
  }

  const verified = await resolved.value.run(reason).catch(() => false)
  return {
    status: 'supported',
    platform: resolved.platform,
    value: {
      verified,
      method: resolved.value.method
    }
  }
}

/**
 * Host-only `SUDO_ASKPASS` / `SSH_ASKPASS` / `GIT_ASKPASS` Broker (`L105`).
 *
 * Security invariants (`secret-vault-contracts.md` §5.2):
 * - Strictly rejects `mcp-host` or `home-agent` callers — ONLY local `askpass` CLI bridge allowed.
 * - Requires valid positive `parentPid > 1` and non-empty `parentCommandSummary` shown in host-verified zone.
 * - Pre-stored OS/elevation credentials MUST be in `locked` tier (never `standard`).
 * - Always fails closed on Kill-Switch, biometric denial, or prompt cancellation.
 */
export class SecretVaultAskpassBroker {
  private readonly deps: AskpassBrokerDeps

  constructor(deps: AskpassBrokerDeps) {
    this.deps = deps
  }

  async handleAskpass(request: AskpassRequest): Promise<AskpassResponse> {
    if (this.deps.isEnabled && !this.deps.isEnabled()) {
      throw new SecretVaultError(SecretVaultErrorCode.Disabled, 'Secret Vault is disabled')
    }
    if (this.deps.isKillSwitchActive?.()) {
      throw new SecretVaultError(
        SecretVaultErrorCode.KillSwitchActive,
        'Secret Vault Kill-Switch is active'
      )
    }

    // Hard boundary: askpass MUST NEVER be callable from MCP or model agent tools.
    if (request.caller && request.caller !== 'askpass') {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        `ASKPASS_CALLER_FORBIDDEN: caller "${request.caller}" is not permitted to invoke askpass`
      )
    }

    if (!VALID_PROTOCOLS.has(request.protocol)) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        `Invalid askpass protocol: ${String(request.protocol)}`
      )
    }
    if (!Number.isInteger(request.parentPid) || request.parentPid <= 1) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        'Valid parentPid (> 1) is required for askpass verification'
      )
    }
    const parentCommandSummary = request.parentCommandSummary?.trim().slice(0, 300) ?? ''
    if (!parentCommandSummary) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        'parentCommandSummary is required for askpass host-verified confirmation'
      )
    }

    const promptText =
      (request.promptText ?? '').trim().slice(0, 240) || `${request.protocol} authentication`
    const keyName = request.keyName?.trim() || DEFAULT_KEY_BY_PROTOCOL[request.protocol]

    const storedMeta = await this.deps.getStoredEntryMeta?.(keyName)
    if (storedMeta && storedMeta.sensitivity !== 'locked') {
      throw new SecretVaultError(
        SecretVaultErrorCode.MasterLocked,
        `Pre-stored askpass credential "${keyName}" must use locked (passphrase-wrapped) tier`
      )
    }

    const storedSecret = storedMeta ? await this.deps.resolveLockedSecret?.(keyName) : null

    if (storedSecret) {
      const bioReason = `Authorize ${request.protocol} (PID ${request.parentPid}: ${parentCommandSummary})`
      const bio = await attemptOsBiometricVerification(
        bioReason,
        this.deps.biometrics,
        this.deps.platform
      )
      if (bio.status === 'supported') {
        if (bio.value.verified) {
          return {
            approved: true,
            secret: storedSecret,
            authMethod: bio.value.method,
            keyName
          }
        }
        throw new SecretVaultError(
          SecretVaultErrorCode.UserDenied,
          'Biometric verification for askpass was denied'
        )
      }

      // Biometric unavailable/degraded on this platform: NEVER silently approve; require prompt window.
      const fallback = await this.deps.promptHumanFallback({
        protocol: request.protocol,
        parentPid: request.parentPid,
        parentCommandSummary,
        promptText,
        keyName,
        collectMissing: false,
        biometricFallbackReason: bio.reasonCode
      })
      if (!fallback.approved) {
        throw new SecretVaultError(
          SecretVaultErrorCode.UserDenied,
          'User denied askpass confirmation'
        )
      }
      return {
        approved: true,
        secret: storedSecret,
        authMethod: 'prompt_window',
        keyName
      }
    }

    // No pre-stored locked entry: collect one-shot credential via isolated JIT prompt window.
    const collected = await this.deps.promptHumanFallback({
      protocol: request.protocol,
      parentPid: request.parentPid,
      parentCommandSummary,
      promptText,
      keyName,
      collectMissing: true
    })
    if (!collected.approved || !collected.collectedSecret) {
      throw new SecretVaultError(SecretVaultErrorCode.UserDenied, 'User cancelled askpass prompt')
    }
    return {
      approved: true,
      secret: collected.collectedSecret,
      authMethod: 'prompt_window',
      keyName
    }
  }
}
