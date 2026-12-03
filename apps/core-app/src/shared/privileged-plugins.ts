import {
  HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  resolveSdkApiVersion
} from '@talex-touch/utils/plugin'
import { normalizePermissionId } from '@talex-touch/utils/permission'

/**
 * Host capability permission policy (SDK 261130+ unbundled plugin architecture).
 *
 * Historically, host capabilities were bound to hardcoded bundled plugin names in
 * `PRIVILEGED_PLUGIN_CAPABILITIES`, and `PRIVILEGED_PLUGIN_NAMES` locked those plugins as
 * "client-managed / bundled". Starting in SDK 261130:
 * - No plugins are bundled into CoreApp (`PRIVILEGED_PLUGIN_NAMES` is empty).
 * - Non-high-risk host capabilities are authorized via standard manifest permissions.
 * - High-risk host capabilities (`hosts`, `systemActions*`, `browserData`, `windowManager`,
 *   `windowPresets`, `workspaceScripts`, `batchRenameFilesystem`, `snipasteProcess`) are
 *   authorized via explicit `HIGH`-risk manifest permissions AND require `sdkapi >= 261130`.
 */

export const PRIVILEGED_PLUGIN_CAPABILITIES = {
  /** Opens URLs in a chosen browser. */
  browserOpen: ['touch-browser-open'],
  /** Scans browser profile data, and owns the bookmarks indexed source. */
  browserData: ['touch-browser-data'],
  /** Runs everyday system actions (lock, mute, settings). */
  systemActionsBasic: ['touch-quick-actions'],
  /** Runs advanced destructive system actions (shutdown, restart). */
  systemActionsAdvanced: ['touch-system-actions'],
  /** Enumerates and manipulates OS windows. */
  windowManager: ['touch-window-manager'],
  /** Applies saved window geometry presets. */
  windowPresets: ['touch-window-presets'],
  /** Lists and runs scripts from a selected workspace. */
  workspaceScripts: ['touch-workspace-scripts'],
  /** Renames files in a chosen directory. */
  batchRenameFilesystem: ['touch-batch-rename'],
  /** Spawns and tracks the screenshot helper process. */
  snipasteProcess: ['touch-snipaste'],
  /** Reads and atomically updates the OS hosts file. */
  hosts: ['touch-hosts'],
  /** Reads VS Code recent-project metadata and opens host-issued targets. */
  vscodeProjects: ['touch-vscode-projects'],
  /** Reads a bounded Orca summary and opens Orca. */
  orca: ['touch-orca'],
  /** Reads sanitized local AI-session metadata. */
  aiSessions: ['touch-ai-sessions'],
  /** Converts approved image inputs through the bounded host renderer. */
  imageTools: ['touch-image'],
  /** Publishes snippet packs to Nexus using signed-in account credentials. */
  snippetsCloudPublish: ['touch-snippets']
} as const satisfies Record<string, readonly string[]>

export type PrivilegedPluginCapability = keyof typeof PRIVILEGED_PLUGIN_CAPABILITIES

export interface HostCapabilityPermissionPolicy {
  readonly permissionId: string
  readonly highRisk: boolean
  readonly minSdkApi?: number
}

/**
 * Canonical manifest permission & minimum SDK gate for every host capability.
 * High-risk capabilities require BOTH manifest declaration/user grant AND `sdkapi >= 261130`.
 */
export const HOST_CAPABILITY_PERMISSIONS: Readonly<
  Record<PrivilegedPluginCapability, HostCapabilityPermissionPolicy>
> = Object.freeze({
  browserOpen: Object.freeze({ permissionId: 'system.browser-open', highRisk: false }),
  vscodeProjects: Object.freeze({ permissionId: 'fs.vscode-projects', highRisk: false }),
  orca: Object.freeze({ permissionId: 'system.orca', highRisk: false }),
  aiSessions: Object.freeze({ permissionId: 'intelligence.sessions', highRisk: false }),
  imageTools: Object.freeze({ permissionId: 'media.image-tools', highRisk: false }),
  snippetsCloudPublish: Object.freeze({ permissionId: 'account.cloud-publish', highRisk: false }),

  // High-risk host capabilities: explicit HIGH-risk manifest permission + SDK 261130+ gate
  hosts: Object.freeze({
    permissionId: 'system.hosts',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  systemActionsBasic: Object.freeze({
    permissionId: 'system.actions.basic',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  systemActionsAdvanced: Object.freeze({
    permissionId: 'system.actions.advanced',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  browserData: Object.freeze({
    permissionId: 'system.browser-data',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  windowManager: Object.freeze({
    permissionId: 'window.manage',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  windowPresets: Object.freeze({
    permissionId: 'window.presets',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  workspaceScripts: Object.freeze({
    permissionId: 'system.workspace-scripts',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  batchRenameFilesystem: Object.freeze({
    permissionId: 'fs.batch-rename',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  }),
  snipasteProcess: Object.freeze({
    permissionId: 'system.snipaste',
    highRisk: true,
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION
  })
})

/**
 * Official first-party plugins permitted to register in-process renderer widgets.
 * Separate from `PRIVILEGED_PLUGIN_NAMES` (which is empty under the SDK 261130 unbundled
 * architecture) so official plugins installed from the Store can still render vetted in-process
 * widgets while untrusted third-party plugins remain fail-closed.
 */
const OFFICIAL_IN_PROCESS_WIDGET_EXTRAS = ['touch-intelligence', 'touch-translation'] as const

export const TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES: readonly string[] = Object.freeze([
  ...new Set([
    ...Object.values(PRIVILEGED_PLUGIN_CAPABILITIES).flat(),
    ...OFFICIAL_IN_PROCESS_WIDGET_EXTRAS
  ])
])

const TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES_LOWER: ReadonlySet<string> = new Set(
  TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES.map((name) => name.toLowerCase())
)

export const TRUSTED_WIDGET_PROVENANCE_SOURCES = Object.freeze([
  'nexus-attested',
  'bundled-seed',
  'dev-local'
] as const)

export type TrustedWidgetProvenanceSource = (typeof TRUSTED_WIDGET_PROVENANCE_SOURCES)[number]

export interface TrustedWidgetProvenance {
  readonly verified: boolean
  readonly source?: TrustedWidgetProvenanceSource
  readonly pluginName: string
}

const TRUSTED_WIDGET_PROVENANCE_SOURCE_SET: ReadonlySet<string> = new Set(
  TRUSTED_WIDGET_PROVENANCE_SOURCES
)

/**
 * Plugins reserved for a bundled client runtime.
 * Empty under the SDK 261130 unbundled architecture: all plugins are installed and updated
 * independently through the Store and authorized via manifest permissions.
 */
export const PRIVILEGED_PLUGIN_NAMES: readonly string[] = Object.freeze([])

const PRIVILEGED_PLUGIN_NAMES_LOWER: ReadonlySet<string> = new Set(
  PRIVILEGED_PLUGIN_NAMES.map((name) => name.toLowerCase())
)

/**
 * Checks whether a plugin's manifest permissions and sdkapi satisfy the policy for a host
 * capability. Runtime user grant is additionally enforced by PermissionGuard / PermissionStore.
 */
export function isHostCapabilityPermitted(
  capability: PrivilegedPluginCapability,
  declaredPermissions: { required?: readonly string[]; optional?: readonly string[] } | undefined,
  sdkapi: unknown
): boolean {
  const policy = HOST_CAPABILITY_PERMISSIONS[capability]
  if (!policy) return false

  if (typeof policy.minSdkApi === 'number') {
    const resolvedSdk = resolveSdkApiVersion(sdkapi)
    if (resolvedSdk === undefined || resolvedSdk < policy.minSdkApi) {
      return false
    }
  }

  const normalizedTarget = normalizePermissionId(policy.permissionId)
  const declared = [
    ...(declaredPermissions?.required ?? []),
    ...(declaredPermissions?.optional ?? [])
  ]
  return declared.some((id) => normalizePermissionId(id) === normalizedTarget)
}

/**
 * Normalizes a plugin name for filesystem collision and reservation comparisons across
 * case-insensitive APFS/NTFS filesystems (including Windows NTFS trailing dot/space stripping).
 */
export function normalizePluginNameForCollision(pluginName: string): string {
  return pluginName
    .trim()
    .replace(/[. ]+$/g, '')
    .toLowerCase()
}

/**
 * Rejects leading/trailing whitespace or trailing dots/spaces that Windows NTFS silently strips
 * when mapping directory names.
 */
export function hasUnsafePluginNameEdgeChars(pluginName: string): boolean {
  return pluginName !== pluginName.trim() || /[. ]$/.test(pluginName)
}

/**
 * Case-insensitive reservation check for bundled-only plugin names.
 * Returns false for all plugins under the unbundled SDK 261130 architecture.
 */
export function isReservedPrivilegedPluginName(pluginName: string | undefined): boolean {
  if (typeof pluginName !== 'string') {
    return false
  }
  const normalized = normalizePluginNameForCollision(pluginName)
  return normalized.length > 0 && PRIVILEGED_PLUGIN_NAMES_LOWER.has(normalized)
}

/**
 * Case-insensitive / NTFS-collision-normalized reservation check for official plugin names
 * that are allowlisted for in-process renderer widget execution.
 * Untrusted third-party packages must never claim these names without verified first-party
 * provenance (cryptographic Nexus attestation or bundled official seed).
 */
export function isReservedTrustedWidgetPluginName(pluginName: string | undefined): boolean {
  if (typeof pluginName !== 'string') {
    return false
  }
  const normalized = normalizePluginNameForCollision(pluginName)
  return normalized.length > 0 && TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES_LOWER.has(normalized)
}

/**
 * Validates a main-process-asserted provenance record for an in-process renderer widget payload.
 */
export function isTrustedWidgetProvenanceVerified(
  provenance: unknown,
  expectedPluginName: string
): boolean {
  if (!provenance || typeof provenance !== 'object') {
    return false
  }
  const candidate = provenance as Partial<TrustedWidgetProvenance>
  return (
    candidate.verified === true &&
    typeof candidate.pluginName === 'string' &&
    candidate.pluginName === expectedPluginName &&
    typeof candidate.source === 'string' &&
    TRUSTED_WIDGET_PROVENANCE_SOURCE_SET.has(candidate.source)
  )
}

/** Legacy reference list of official system-action plugin names. */
export const SYSTEM_ACTION_PLUGIN_NAMES: readonly string[] = Object.freeze([
  ...PRIVILEGED_PLUGIN_CAPABILITIES.systemActionsBasic,
  ...PRIVILEGED_PLUGIN_CAPABILITIES.systemActionsAdvanced
])

/**
 * Legacy name-match helper retained for diagnostic metadata and migration tests.
 * Host capability admission is governed by `isHostCapabilityPermitted` (manifest permission + SDK).
 */
export function isPrivilegedPluginFor(
  capability: PrivilegedPluginCapability,
  pluginName: string | undefined
): boolean {
  if (!pluginName) {
    return false
  }
  return (PRIVILEGED_PLUGIN_CAPABILITIES[capability] as readonly string[]).includes(pluginName)
}

/** Canonical official plugin name associated with a capability (for diagnostic metadata). */
export function privilegedPluginFor(capability: PrivilegedPluginCapability): string {
  const names = PRIVILEGED_PLUGIN_CAPABILITIES[capability] as readonly string[]
  if (!names || names.length !== 1) {
    throw new Error(
      `privilegedPluginFor('${capability}') has ${names?.length ?? 0} holders; use isPrivilegedPluginFor`
    )
  }
  return names[0]!
}
