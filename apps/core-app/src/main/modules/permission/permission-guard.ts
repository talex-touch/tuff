/**
 * Permission Guard
 *
 * Runtime permission checking and interception.
 * Performance target: < 5ms per check (verified via timing instrumentation)
 */

import type { PermissionStore } from './permission-store'
import { getLogger } from '@talex-touch/utils/common/logger'
import { normalizePermissionId, permissionRegistry } from '@talex-touch/utils/permission'

const permissionGuardLog = getLogger('permission-guard')

/**
 * Permission check result
 */
export interface PermissionCheckResult {
  /** Whether permission is granted */
  allowed: boolean
  /** Machine-readable error code */
  code?: 'PERMISSION_DENIED' | 'SDKAPI_BLOCKED' | 'HOST_ONLY_CAPABILITY' | 'CAPABILITY_CIRCUIT_OPEN'
  /** Reason for denial if not allowed */
  reason?: string
  /** Whether to show permission request dialog */
  showRequest?: boolean
  /** Permission ID that was checked */
  permissionId: string
  /** Plugin ID */
  pluginId: string
  /** Check duration in milliseconds (for performance monitoring) */
  durationMs?: number
}

type PermissionDeniedError = Error & {
  code: 'PERMISSION_DENIED' | 'SDKAPI_BLOCKED' | 'HOST_ONLY_CAPABILITY' | 'CAPABILITY_CIRCUIT_OPEN'
  permissionId: string
  pluginId: string
}

/**
 * Exhaustive host-only transport channel prefixes that plugins MUST NEVER access (`L107`).
 */
export const HOST_ONLY_CHANNEL_PREFIXES: readonly string[] = Object.freeze([
  'secret-vault:',
  'session-orchestration:',
  'remote-companion:',
  'browser:',
  'browser-connection:',
  'launcher-widgets:',
  'devops:',
  'privacy:',
  'sync:'
])

export const HIGH_RISK_CIRCUIT_BREAKER_PERMISSIONS: ReadonlySet<string> = new Set([
  'system.shell',
  'system.hosts',
  'system.actions.basic',
  'system.actions.advanced',
  'system.browser-data',
  'system.workspace-scripts',
  'system.snipaste',
  'window.manage',
  'window.presets',
  'window.widget',
  'fs.batch-rename',
  'fs.execute',
  'intelligence.admin'
])

export interface CapabilityAuditEntry {
  readonly timestamp: number
  readonly pluginId: string
  readonly apiName: string
  readonly permissionId: string
  readonly outcome: 'allowed' | 'denied' | 'host_only_blocked' | 'circuit_tripped' | 'circuit_open'
}

export interface PermissionCircuitBreakerOptions {
  readonly windowMs?: number
  readonly maxCallsPerWindow?: number
  readonly cooldownMs?: number
  readonly now?: () => number
  readonly maxAuditEntries?: number
}

/**
 * API to permission mapping
 */
export interface ApiPermissionMapping {
  /** API pattern (e.g., 'fs:read', 'clipboard:*') */
  pattern: string
  /** Required permission IDs */
  permissions: string[]
  /** Whether all permissions are required (AND) or any (OR) */
  requireAll?: boolean
}

/**
 * Built-in API permission mappings
 */
export const API_PERMISSION_MAPPINGS: ApiPermissionMapping[] = [
  // Filesystem APIs
  { pattern: 'fs:read', permissions: ['fs.read'] },
  { pattern: 'fs:write', permissions: ['fs.write'] },
  { pattern: 'fs:execute', permissions: ['fs.execute'] },
  { pattern: 'fs:delete', permissions: ['fs.write'] },
  { pattern: 'fs:watch', permissions: ['fs.read'] },
  { pattern: 'fs:index', permissions: ['fs.index'] },
  { pattern: 'fs:tfile', permissions: ['fs.tfile'] },

  // Clipboard APIs
  { pattern: 'clipboard:read', permissions: ['clipboard.read'] },
  { pattern: 'clipboard:write', permissions: ['clipboard.write'] },
  { pattern: 'clipboard:get*', permissions: ['clipboard.read'] },
  { pattern: 'clipboard:set*', permissions: ['clipboard.write'] },

  // Network APIs
  { pattern: 'network:fetch', permissions: ['network.internet'] },
  { pattern: 'network:request', permissions: ['network.internet'] },
  { pattern: 'network:download', permissions: ['network.download'] },
  { pattern: 'network:local*', permissions: ['network.local'] },

  // System APIs
  { pattern: 'shell:*', permissions: ['system.shell'] },
  { pattern: 'system:shell', permissions: ['system.shell'] },
  { pattern: 'system:exec', permissions: ['system.shell'] },
  { pattern: 'notification:*', permissions: ['system.notification'] },
  { pattern: 'tray:*', permissions: ['system.tray'] },
  { pattern: 'shortcon:reg', permissions: ['system.shortcut'] },

  // Intelligence APIs
  { pattern: 'intelligence:agent:tool:approve', permissions: ['intelligence.admin'] },
  { pattern: 'intelligence:agent:session:trace:export', permissions: ['intelligence.admin'] },
  { pattern: 'intelligence:agent:tool:*', permissions: ['intelligence.agents'] },
  { pattern: 'intelligence:agent:execute', permissions: ['intelligence.agents'] },
  { pattern: 'intelligence:agent:*', permissions: ['intelligence.basic'] },
  { pattern: 'intelligence:agent:session:*', permissions: ['intelligence.basic'] },
  { pattern: 'intelligence:*', permissions: ['intelligence.basic'] },

  // Storage APIs
  { pattern: 'storage:plugin:*', permissions: ['storage.plugin'] },
  { pattern: 'storage:shared:*', permissions: ['storage.shared'] },
  { pattern: 'storage:sqlite:*', permissions: ['storage.sqlite'] },

  // Window APIs
  { pattern: 'window:new', permissions: ['window.create'] },
  { pattern: 'window:visible', permissions: ['window.create'] },
  { pattern: 'window:command', permissions: ['window.create'] },
  { pattern: 'window:property', permissions: ['window.create'] },
  { pattern: 'window:create', permissions: ['window.create'] },
  { pattern: 'window:open', permissions: ['window.create'] },
  { pattern: 'window:capture', permissions: ['window.capture'] },
  { pattern: 'window:widget', permissions: ['window.widget'] },
  { pattern: 'plugin:widget:*', permissions: ['window.widget'] },
  { pattern: 'screen:capture', permissions: ['window.capture'] },

  // Native APIs
  { pattern: 'native:screenshot:*', permissions: ['window.capture'] },
  { pattern: 'native:file-index:*', permissions: ['fs.index'] },
  { pattern: 'native:file:open', permissions: ['fs.execute'] },
  { pattern: 'native:file:*', permissions: ['fs.read'] },
  { pattern: 'native:media:*', permissions: ['media.read'] },

  // Localization and Domain Lexicon APIs
  { pattern: 'i18n:*', permissions: ['i18n.read'] },
  { pattern: 'lexicon:resolve', permissions: ['lexicon.read'] },
  { pattern: 'lexicon:search', permissions: ['lexicon.read'] },
  { pattern: 'lexicon:register', permissions: ['lexicon.register'] },

  // Search APIs
  { pattern: 'search:root-results:*', permissions: ['search.root-results'] },

  // Flow Transfer APIs
  { pattern: 'flow:native:*', permissions: ['network.internet'] },
  { pattern: 'flow:*', permissions: ['storage.shared'] },

  // DivisionBox APIs
  { pattern: 'division-box:*', permissions: ['window.create'] }
]

/**
 * PermissionGuard - Runtime permission checking
 */
export class PermissionGuard {
  private store: PermissionStore
  private mappings: Map<string, ApiPermissionMapping> = new Map()
  private performanceStats = {
    totalChecks: 0,
    totalDurationMs: 0,
    maxDurationMs: 0,
    slowChecks: 0 // > 5ms
  }

  /** API names that reached check() with no mapping, and how often. See #915. */
  private unmappedApis = new Map<string, { count: number; plugins: Set<string> }>()
  private readonly circuitWindowMs: number
  private readonly circuitMaxCalls: number
  private readonly circuitCooldownMs: number
  private readonly clockNow: () => number
  private readonly maxAuditEntries: number
  private readonly highRiskTimestamps = new Map<string, number[]>()
  private readonly openCircuits = new Map<string, number>()
  private readonly capabilityAuditLog: CapabilityAuditEntry[] = []

  constructor(store: PermissionStore, circuitOptions?: PermissionCircuitBreakerOptions) {
    this.store = store
    this.circuitWindowMs = circuitOptions?.windowMs ?? 10_000
    this.circuitMaxCalls = circuitOptions?.maxCallsPerWindow ?? 60
    this.circuitCooldownMs = circuitOptions?.cooldownMs ?? 30_000
    this.clockNow = circuitOptions?.now ?? (() => Date.now())
    this.maxAuditEntries = circuitOptions?.maxAuditEntries ?? 500

    // Index mappings for faster lookup
    for (const mapping of API_PERMISSION_MAPPINGS) {
      this.mappings.set(mapping.pattern, mapping)
    }
  }

  private appendCapabilityAudit(entry: CapabilityAuditEntry): void {
    if (this.capabilityAuditLog.length >= this.maxAuditEntries) {
      this.capabilityAuditLog.shift()
    }
    this.capabilityAuditLog.push(entry)
  }

  getCapabilityAuditLog(pluginId?: string): readonly CapabilityAuditEntry[] {
    if (!pluginId) return [...this.capabilityAuditLog]
    return this.capabilityAuditLog.filter((entry) => entry.pluginId === pluginId)
  }

  isCircuitOpen(pluginId: string): boolean {
    const until = this.openCircuits.get(pluginId)
    if (until === undefined) return false
    if (this.clockNow() >= until) {
      this.openCircuits.delete(pluginId)
      return false
    }
    return true
  }

  resetCircuit(pluginId: string): void {
    this.openCircuits.delete(pluginId)
    this.highRiskTimestamps.delete(pluginId)
  }

  /**
   * Check if plugin has permission for an API call
   */
  check(pluginId: string, apiName: string, sdkapi?: number): PermissionCheckResult {
    const startTime = performance.now()

    // Fail-closed host-only boundary check before any mapping lookup (`L107`).
    for (const hostPrefix of HOST_ONLY_CHANNEL_PREFIXES) {
      if (apiName.startsWith(hostPrefix)) {
        const duration = performance.now() - startTime
        this.recordPerformance(duration)
        this.appendCapabilityAudit({
          timestamp: this.clockNow(),
          pluginId,
          apiName,
          permissionId: 'host.only',
          outcome: 'host_only_blocked'
        })
        return {
          allowed: false,
          code: 'HOST_ONLY_CAPABILITY',
          permissionId: 'host.only',
          pluginId,
          reason: `Channel "${apiName}" is host-only and forbidden for plugins`,
          showRequest: false,
          durationMs: duration
        }
      }
    }

    // Find matching permission mapping
    const requiredPermissions = this.getRequiredPermissions(apiName)

    if (requiredPermissions.length === 0) {
      // Unmapped names are allowed, which makes this an opt-in denylist keyed on a
      // hand-maintained table rather than a default-deny gate (#915). What still reaches
      // here is a name that matches no API pattern AND is not a registered permission —
      // i.e. one nothing in the permission model knows about at all. Every literal the
      // main process passes today is one or the other, so this branch should be empty in
      // practice; recording it is how a new one gets noticed.
      //
      // An allow that leaves a trace is still a gap, but it is a countable gap rather
      // than a silent one.
      this.recordUnmappedApi(pluginId, apiName)

      const duration = performance.now() - startTime
      this.recordPerformance(duration)
      return {
        allowed: true,
        permissionId: '',
        pluginId,
        durationMs: duration
      }
    }

    const normalizedRequired = requiredPermissions.map((id) => normalizePermissionId(id))
    const touchesHighRisk = normalizedRequired.some((id) =>
      HIGH_RISK_CIRCUIT_BREAKER_PERMISSIONS.has(id)
    )

    if (touchesHighRisk && this.isCircuitOpen(pluginId)) {
      const duration = performance.now() - startTime
      this.recordPerformance(duration)
      this.appendCapabilityAudit({
        timestamp: this.clockNow(),
        pluginId,
        apiName,
        permissionId: normalizedRequired[0]!,
        outcome: 'circuit_open'
      })
      return {
        allowed: false,
        code: 'CAPABILITY_CIRCUIT_OPEN',
        permissionId: normalizedRequired[0]!,
        pluginId,
        reason: `Plugin "${pluginId}" high-risk capability circuit breaker is open due to anomalous burst`,
        showRequest: false,
        durationMs: duration
      }
    }

    // Check each required permission
    for (const normalizedPermissionId of normalizedRequired) {
      const accessState = this.store.checkPermissionAccess(pluginId, normalizedPermissionId, sdkapi)

      if (!accessState.allowed) {
        const duration = performance.now() - startTime
        this.recordPerformance(duration)
        this.appendCapabilityAudit({
          timestamp: this.clockNow(),
          pluginId,
          apiName,
          permissionId: normalizedPermissionId,
          outcome: 'denied'
        })
        const blockedByDeclaration = accessState.reason === 'not-declared'
        const blockedBySdk = accessState.reason === 'incompatible-sdk'
        const reason = blockedByDeclaration
          ? accessState.hasHistoricalGrant
            ? `Permission '${normalizedPermissionId}' was previously granted but is no longer declared`
            : `Permission '${normalizedPermissionId}' is not declared in plugin manifest`
          : blockedBySdk
            ? `Plugin "${pluginId}" is blocked because sdkapi is incompatible with the enforced runtime baseline`
            : `Permission '${normalizedPermissionId}' not granted`
        return {
          allowed: false,
          code: blockedBySdk ? 'SDKAPI_BLOCKED' : 'PERMISSION_DENIED',
          permissionId: normalizedPermissionId,
          pluginId,
          reason,
          showRequest: blockedBySdk ? false : !blockedByDeclaration,
          durationMs: duration
        }
      }
    }

    if (touchesHighRisk) {
      const nowMs = this.clockNow()
      const cutoff = nowMs - this.circuitWindowMs
      const history = this.highRiskTimestamps.get(pluginId) ?? []
      let firstValid = 0
      while (firstValid < history.length && history[firstValid]! <= cutoff) {
        firstValid += 1
      }
      const active = firstValid > 0 ? history.slice(firstValid) : history
      active.push(nowMs)
      this.highRiskTimestamps.set(pluginId, active)

      if (active.length > this.circuitMaxCalls) {
        this.openCircuits.set(pluginId, nowMs + this.circuitCooldownMs)
        const duration = performance.now() - startTime
        this.recordPerformance(duration)
        this.appendCapabilityAudit({
          timestamp: nowMs,
          pluginId,
          apiName,
          permissionId: normalizedRequired[0]!,
          outcome: 'circuit_tripped'
        })
        return {
          allowed: false,
          code: 'CAPABILITY_CIRCUIT_OPEN',
          permissionId: normalizedRequired[0]!,
          pluginId,
          reason: `Plugin "${pluginId}" exceeded high-risk capability rate budget (${this.circuitMaxCalls}/${this.circuitWindowMs}ms); circuit tripped`,
          showRequest: false,
          durationMs: duration
        }
      }
      this.appendCapabilityAudit({
        timestamp: nowMs,
        pluginId,
        apiName,
        permissionId: normalizedRequired[0]!,
        outcome: 'allowed'
      })
    }

    const duration = performance.now() - startTime
    this.recordPerformance(duration)
    return {
      allowed: true,
      permissionId: normalizedRequired[0]!,
      pluginId,
      durationMs: duration
    }
  }

  /**
   * Record performance metrics for monitoring
   */
  private recordPerformance(durationMs: number): void {
    this.performanceStats.totalChecks++
    this.performanceStats.totalDurationMs += durationMs
    if (durationMs > this.performanceStats.maxDurationMs) {
      this.performanceStats.maxDurationMs = durationMs
    }
    if (durationMs > 5) {
      this.performanceStats.slowChecks++
    }
  }

  /**
   * Get performance statistics
   */
  getPerformanceStats(): {
    totalChecks: number
    avgDurationMs: number
    maxDurationMs: number
    slowChecks: number
    meetsTarget: boolean
  } {
    const avg =
      this.performanceStats.totalChecks > 0
        ? this.performanceStats.totalDurationMs / this.performanceStats.totalChecks
        : 0
    return {
      totalChecks: this.performanceStats.totalChecks,
      avgDurationMs: Math.round(avg * 100) / 100,
      maxDurationMs: Math.round(this.performanceStats.maxDurationMs * 100) / 100,
      slowChecks: this.performanceStats.slowChecks,
      meetsTarget: avg < 5 && this.performanceStats.maxDurationMs < 10
    }
  }

  /**
   * Reset performance statistics
   */
  resetPerformanceStats(): void {
    this.performanceStats = {
      totalChecks: 0,
      totalDurationMs: 0,
      maxDurationMs: 0,
      slowChecks: 0
    }
  }

  /**
   * Check permission and throw if denied
   */
  enforce(pluginId: string, apiName: string, sdkapi?: number): void {
    const result = this.check(pluginId, apiName, sdkapi)
    if (!result.allowed) {
      const error = new Error(`Permission denied: ${result.reason}`) as PermissionDeniedError
      error.code = result.code ?? 'PERMISSION_DENIED'
      error.permissionId = result.permissionId
      error.pluginId = pluginId
      throw error
    }
  }

  /**
   * Get required permissions for an API
   */
  private recordUnmappedApi(pluginId: string, apiName: string): void {
    const entry = this.unmappedApis.get(apiName)
    if (entry) {
      entry.count += 1
      entry.plugins.add(pluginId)
      return
    }

    this.unmappedApis.set(apiName, { count: 1, plugins: new Set([pluginId]) })
    // First sighting only: these repeat per call and would drown the log otherwise.
    permissionGuardLog.warn(
      `"${apiName}" matches no entry in API_PERMISSION_MAPPINGS and was allowed by default.`,
      { meta: { apiName, pluginId } }
    )
  }

  /**
   * Every unmapped name seen so far. This is the inventory a default-deny flip needs: each
   * entry is either an API that should require a permission, or one that should be declared
   * as deliberately public.
   */
  getUnmappedApis(): { apiName: string; count: number; plugins: string[] }[] {
    return [...this.unmappedApis.entries()]
      .map(([apiName, entry]) => ({ apiName, count: entry.count, plugins: [...entry.plugins] }))
      .sort((left, right) => right.count - left.count)
  }

  getRequiredPermissions(apiName: string): string[] {
    // Exact match
    const exact = this.mappings.get(apiName)
    if (exact) {
      return exact.permissions.map((permissionId) => normalizePermissionId(permissionId))
    }

    // Wildcard match
    for (const [pattern, mapping] of this.mappings) {
      if (this.matchPattern(pattern, apiName)) {
        return mapping.permissions.map((permissionId) => normalizePermissionId(permissionId))
      }
    }

    // Two vocabularies reach this function. `API_PERMISSION_MAPPINGS` is keyed on
    // colon-separated *API names* (`clipboard:read`), but `withPermission` and
    // `createProtectedRegister` name a dotted *permission id* directly
    // (`system.shell`) — and channel-guard passes that straight through as the
    // apiName. No pattern contains a dot, so every one of those fell off the end
    // and was waved through: the terminal, network, plugin-window, localization
    // and agent-execution gates were all allow-everything (#915).
    //
    // A name that is a registered permission is required as itself. There is no
    // ambiguity to resolve — API names use colons and permission ids use dots.
    const normalized = normalizePermissionId(apiName)
    if (permissionRegistry.get(normalized)) {
      return [normalized]
    }

    return []
  }

  /**
   * Match API name against pattern
   */
  private matchPattern(pattern: string, apiName: string): boolean {
    // Handle wildcard patterns
    if (pattern.endsWith('*')) {
      const prefix = pattern.slice(0, -1)
      return apiName.startsWith(prefix)
    }

    if (pattern.includes('*')) {
      // Convert to regex
      const regex = new RegExp(`^${pattern.replace(/\*/g, '.*')}$`)
      return regex.test(apiName)
    }

    return pattern === apiName
  }

  /**
   * Register custom API permission mapping
   */
  registerMapping(mapping: ApiPermissionMapping): void {
    this.mappings.set(mapping.pattern, {
      ...mapping,
      permissions: mapping.permissions.map((permissionId) => normalizePermissionId(permissionId))
    })
  }

  /**
   * Get all registered mappings
   */
  getMappings(): ApiPermissionMapping[] {
    return Array.from(this.mappings.values())
  }

  /**
   * Check if an API requires any permission
   */
  requiresPermission(apiName: string): boolean {
    return this.getRequiredPermissions(apiName).length > 0
  }

  /**
   * Get permission definition for display
   */
  getPermissionInfo(permissionId: string) {
    return permissionRegistry.get(permissionId)
  }
}
