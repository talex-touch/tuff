import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

export const PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL = 'plugin:secret-cleanup:inspect'
export const PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL = 'plugin:secret-cleanup:execute'

export type PluginSecretCleanupTrigger = 'uninstall' | 'permission-revoke' | 'manual'

export interface PluginSecretCleanupSummary {
  readonly pluginName: string
  readonly credentialsCount: number
  readonly storageSecretCount: number
  readonly preferenceSecretCount: number
  readonly vaultBindingCount: number
  readonly storageFileCount: number
  readonly storageTotalBytes: number
  readonly tempItemCount: number
  readonly tempTotalBytes: number
  readonly hasSensitiveData: boolean
  readonly hasAnyCleanupTargets: boolean
}

export interface PluginSecretCleanupRequest {
  readonly pluginName: string
  readonly trigger?: PluginSecretCleanupTrigger
  readonly clearCredentials?: boolean
  readonly clearVaultBindings?: boolean
  readonly clearTempFiles?: boolean
  readonly clearStorage?: boolean
  readonly closeSqlite?: boolean
}

export interface PluginSecretCleanupResult {
  readonly success: boolean
  readonly pluginName: string
  readonly trigger: PluginSecretCleanupTrigger
  readonly removedCredentials: number
  readonly removedVaultBindings: number
  readonly clearedTempItems: number
  readonly clearedStorage: boolean
  readonly closedSqlite: boolean
  readonly verifiedClean: boolean
  readonly residualSummary: PluginSecretCleanupSummary
  readonly code?: string
  readonly error?: string
}

export interface PluginSecretCleanupInspectResponse {
  readonly success: boolean
  readonly summary?: PluginSecretCleanupSummary
  readonly code?: string
  readonly error?: string
}

export const pluginSecretCleanupInspectEvent = defineRawEvent<
  { pluginName: string },
  PluginSecretCleanupInspectResponse
>(PLUGIN_SECRET_CLEANUP_INSPECT_CHANNEL)

export const pluginSecretCleanupExecuteEvent = defineRawEvent<
  PluginSecretCleanupRequest,
  PluginSecretCleanupResult
>(PLUGIN_SECRET_CLEANUP_EXECUTE_CHANNEL)
