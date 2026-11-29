/**
 * Permission Store
 *
 * Persistent storage for plugin permissions.
 */

import type {
  PermissionAuditLog,
  PermissionGrant,
  PluginPermissionStatus
} from '@talex-touch/utils/permission'
import type { Client, InValue } from '@libsql/client'
import path from 'node:path'
import { createClient } from '@libsql/client'
import {
  DEFAULT_PERMISSIONS,
  getPermissionIdCandidates,
  getPluginPermissionStatus,
  normalizePermissionId,
  permissionRegistry
} from '@talex-touch/utils/permission'
import { resolveSdkApiVersion } from '@talex-touch/utils/plugin'
import { getLogger } from '@talex-touch/utils/common/logger'
import fse from 'fs-extra'
import { evaluatePermissionPluginSdkHardCutGate } from './permission-ports'

type AuditLogEntry = PermissionAuditLog

interface PermissionData {
  /** Version for migration */
  version: number
  /** Plugin permission grants: { pluginId: { permissionId: PermissionGrant } } */
  grants: Record<string, Record<string, PermissionGrant>>
  /** Audit logs (recent 500 entries) */
  auditLogs?: AuditLogEntry[]
}

export interface PermissionAccessState {
  allowed: boolean
  reason: 'incompatible-sdk' | 'default' | 'granted' | 'not-granted' | 'not-declared'
  hasHistoricalGrant: boolean
}

export type PermissionBackendMode = 'sqlite' | 'degraded/backend-unavailable'

export interface PermissionBackendStatus {
  mode: PermissionBackendMode
  writable: boolean
  reason?: string
}

interface PermissionStoreBackend {
  initialize(): Promise<void>
  load(): Promise<PermissionData>
  persist(data: PermissionData): Promise<void>
  close(): Promise<void>
}

interface PermissionStoreOptions {
  createBackend?: (dbPath: string) => PermissionStoreBackend
}

const CURRENT_VERSION = 1
const MAX_AUDIT_LOGS = 500
const permissionStoreLog = getLogger('permission-store')

class PermissionBackendUnavailableError extends Error {
  code = 'PERMISSION_BACKEND_UNAVAILABLE'

  constructor(message: string) {
    super(message)
    this.name = 'PermissionBackendUnavailableError'
  }
}

function createEmptyData(): PermissionData {
  return {
    version: CURRENT_VERSION,
    grants: {},
    auditLogs: []
  }
}

function cloneData(data: PermissionData): PermissionData {
  return JSON.parse(JSON.stringify(data)) as PermissionData
}

function cloneSessionGrants(
  sessionGrants: Record<string, Set<string>>
): Record<string, Set<string>> {
  return Object.fromEntries(
    Object.entries(sessionGrants).map(([pluginId, permissions]) => [pluginId, new Set(permissions)])
  )
}

function hasPersistedData(data: PermissionData): boolean {
  return Object.keys(data.grants).length > 0 || (data.auditLogs?.length ?? 0) > 0
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return String(value)
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

class SqlitePermissionBackend {
  private readonly dbPath: string
  private client: Client | null = null

  constructor(dbPath: string) {
    this.dbPath = dbPath
  }

  async initialize(): Promise<void> {
    await fse.ensureDir(path.dirname(this.dbPath))
    this.client = createClient({ url: `file:${this.dbPath}` })
    await this.client.execute(`
      CREATE TABLE IF NOT EXISTS permission_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `)
    await this.client.execute(`
      CREATE TABLE IF NOT EXISTS permission_grants (
        plugin_id TEXT NOT NULL,
        permission_id TEXT NOT NULL,
        granted_at INTEGER NOT NULL,
        granted_by TEXT NOT NULL,
        PRIMARY KEY(plugin_id, permission_id)
      )
    `)
    await this.client.execute(`
      CREATE TABLE IF NOT EXISTS permission_audit_logs (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        plugin_id TEXT NOT NULL,
        action TEXT NOT NULL,
        permission_id TEXT NOT NULL,
        context_json TEXT
      )
    `)
  }

  async load(): Promise<PermissionData> {
    const client = this.ensureClient()
    const grantsResult = await client.execute(`
      SELECT plugin_id, permission_id, granted_at, granted_by
      FROM permission_grants
    `)
    const logsResult = await client.execute(`
      SELECT id, timestamp, plugin_id, action, permission_id, context_json
      FROM permission_audit_logs
      ORDER BY timestamp DESC
      LIMIT ${MAX_AUDIT_LOGS}
    `)
    const versionResult = await client.execute({
      sql: 'SELECT value FROM permission_meta WHERE key = ? LIMIT 1',
      args: ['version']
    })

    const data = createEmptyData()
    const metaVersion = versionResult.rows[0]?.value
    data.version = Math.max(CURRENT_VERSION, asNumber(metaVersion, CURRENT_VERSION))

    for (const row of grantsResult.rows) {
      const pluginId = asString(row.plugin_id)
      const permissionId = normalizePermissionId(asString(row.permission_id))
      if (!pluginId || !permissionId) continue
      if (!data.grants[pluginId]) {
        data.grants[pluginId] = {}
      }
      data.grants[pluginId][permissionId] = {
        pluginId,
        permissionId,
        grantedAt: asNumber(row.granted_at, Date.now()),
        grantedBy: asString(row.granted_by) as PermissionGrant['grantedBy']
      }
    }

    data.auditLogs = logsResult.rows
      .map((row) => {
        let context: Record<string, unknown> | undefined
        const contextText = asString(row.context_json)
        if (contextText) {
          try {
            context = JSON.parse(contextText) as Record<string, unknown>
          } catch {
            context = undefined
          }
        }
        return {
          id: asString(row.id),
          timestamp: asNumber(row.timestamp, Date.now()),
          pluginId: asString(row.plugin_id),
          action: asString(row.action) as AuditLogEntry['action'],
          permissionId: normalizePermissionId(asString(row.permission_id)),
          context
        } satisfies AuditLogEntry
      })
      .filter((entry) => entry.id && entry.pluginId && entry.permissionId)

    return data
  }

  async persist(data: PermissionData): Promise<void> {
    const client = this.ensureClient()
    const statements: Array<{ sql: string; args: InValue[] }> = [
      { sql: 'DELETE FROM permission_grants', args: [] }
    ]

    for (const [pluginId, grants] of Object.entries(data.grants)) {
      for (const grant of Object.values(grants)) {
        statements.push({
          sql: `
            INSERT INTO permission_grants (plugin_id, permission_id, granted_at, granted_by)
            VALUES (?, ?, ?, ?)
          `,
          args: [
            pluginId,
            normalizePermissionId(grant.permissionId),
            grant.grantedAt,
            grant.grantedBy
          ]
        })
      }
    }

    statements.push({ sql: 'DELETE FROM permission_audit_logs', args: [] })
    for (const log of data.auditLogs || []) {
      statements.push({
        sql: `
          INSERT INTO permission_audit_logs (id, timestamp, plugin_id, action, permission_id, context_json)
          VALUES (?, ?, ?, ?, ?, ?)
        `,
        args: [
          log.id,
          log.timestamp,
          log.pluginId,
          log.action,
          normalizePermissionId(log.permissionId),
          log.context ? JSON.stringify(log.context) : null
        ]
      })
    }

    statements.push({
      sql: `
        INSERT INTO permission_meta (key, value)
        VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `,
      args: ['version', String(data.version)]
    })

    await client.batch(statements, 'write')
  }

  async close(): Promise<void> {
    const client = this.client
    if (!client) return
    this.client = null
    await Promise.resolve((client as { close?: () => void | Promise<void> }).close?.())
  }

  private ensureClient(): Client {
    if (!this.client) {
      throw new Error('Permission sqlite backend is not initialized')
    }
    return this.client
  }
}

/**
 * PermissionStore - SQLite-primary permission storage.
 */
export class PermissionStore {
  private dirPath: string
  private sqliteFilePath: string
  private data: PermissionData = createEmptyData()
  private dirty = false
  private initialized = false
  private mutationChain: Promise<void> = Promise.resolve()
  private persistChain: Promise<void> = Promise.resolve()
  private backendMode: PermissionBackendMode = 'degraded/backend-unavailable'
  private backendReason = 'Permission backend is not initialized.'
  private sqliteBackend: PermissionStoreBackend | null = null
  private createBackend: (dbPath: string) => PermissionStoreBackend

  /** Session-level permissions (memory only, cleared on app restart) */
  private sessionGrants: Record<string, Set<string>> = {}

  /** Declared permissions from currently loaded plugin manifests (memory only) */
  private declaredPermissions: Record<string, Set<string>> = {}

  constructor(dirPath: string, options: PermissionStoreOptions = {}) {
    this.dirPath = dirPath
    this.sqliteFilePath = path.join(dirPath, 'permissions.db')
    this.createBackend = options.createBackend ?? ((dbPath) => new SqlitePermissionBackend(dbPath))
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    await fse.ensureDir(this.dirPath)

    let backend: PermissionStoreBackend | null = null
    try {
      backend = this.createBackend(this.sqliteFilePath)
      await backend.initialize()
      const sqliteData = await backend.load()

      if (hasPersistedData(sqliteData)) {
        this.data = sqliteData
      } else {
        this.data = createEmptyData()
      }

      this.sqliteBackend = backend
      this.backendMode = 'sqlite'
      this.backendReason = ''
    } catch (error) {
      await backend?.close().catch(() => {})
      this.data = createEmptyData()
      await this.markBackendUnavailable(error, 'initialize')
    }

    this.initialized = true
  }

  /**
   * Save permissions to persistence backend.
   */
  async flush(): Promise<void> {
    const next = this.persistChain.then(async () => {
      if (!this.dirty) return

      if (this.backendMode !== 'sqlite' || !this.sqliteBackend) {
        throw this.createBackendUnavailableError('flush')
      }

      await this.sqliteBackend.persist(cloneData(this.data))
      this.dirty = false
    })
    this.persistChain = next.catch(() => {})
    try {
      await next
    } catch (error) {
      await this.markBackendUnavailable(error, 'persist')
      throw error
    }
  }

  async shutdown(): Promise<void> {
    try {
      await this.flush()
    } catch {
      // keep degraded shutdown non-fatal
    }
    const backend = this.sqliteBackend
    this.sqliteBackend = null
    await backend?.close().catch(() => {})
  }

  getBackendMode(): PermissionBackendMode {
    return this.backendMode
  }

  getBackendStatus(): PermissionBackendStatus {
    return {
      mode: this.backendMode,
      writable: this.backendMode === 'sqlite',
      reason: this.backendReason || undefined
    }
  }

  private createBackendUnavailableError(action: string): PermissionBackendUnavailableError {
    return new PermissionBackendUnavailableError(
      `[PermissionStore] Cannot ${action}: backend unavailable (${this.backendReason || 'unknown'}).`
    )
  }

  private async markBackendUnavailable(error: unknown, phase: string): Promise<void> {
    const reason = error instanceof Error ? error.message : String(error)
    const backend = this.sqliteBackend
    this.backendMode = 'degraded/backend-unavailable'
    this.backendReason = reason || 'backend unavailable'
    this.sqliteBackend = null
    if (backend) {
      await backend.close().catch(() => {})
    }
    permissionStoreLog.warn(`SQLite backend unavailable during ${phase}`, {
      meta: { reason: this.backendReason, error }
    })
  }

  private ensureWritable(action: string): void {
    if (this.backendMode !== 'sqlite' || !this.sqliteBackend) {
      throw this.createBackendUnavailableError(action)
    }
  }

  private enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const next = this.mutationChain.then(task, task)
    this.mutationChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async commitPersistentMutation(action: string, mutate: () => void): Promise<void> {
    return this.enqueueMutation(async () => {
      this.ensureWritable(action)
      const previous = cloneData(this.data)
      const previousDirty = this.dirty
      const previousSessionGrants = cloneSessionGrants(this.sessionGrants)

      try {
        mutate()
        this.dirty = true
        await this.flush()
      } catch (error) {
        this.data = previous
        this.dirty = previousDirty
        this.sessionGrants = previousSessionGrants
        throw error
      }
    })
  }

  private async commitConditionalMutation<T>(
    action: string,
    mutate: () => { changed: boolean; result: T }
  ): Promise<T> {
    return this.enqueueMutation(async () => {
      this.ensureWritable(action)
      const previous = cloneData(this.data)
      const previousDirty = this.dirty
      const previousSessionGrants = cloneSessionGrants(this.sessionGrants)

      try {
        const outcome = mutate()
        if (!outcome.changed) {
          return outcome.result
        }
        this.dirty = true
        await this.flush()
        return outcome.result
      } catch (error) {
        this.data = previous
        this.dirty = previousDirty
        this.sessionGrants = previousSessionGrants
        throw error
      }
    })
  }

  /**
   * Grant permission to plugin
   */
  async grant(
    pluginId: string,
    permissionId: string,
    grantedBy: 'user' | 'auto' | 'trust' = 'user'
  ): Promise<void> {
    const normalizedPermissionId = normalizePermissionId(permissionId)
    await this.commitPersistentMutation('grant', () => {
      if (!this.data.grants[pluginId]) {
        this.data.grants[pluginId] = {}
      }

      this.data.grants[pluginId][normalizedPermissionId] = {
        pluginId,
        permissionId: normalizedPermissionId,
        grantedAt: Date.now(),
        grantedBy
      }

      this.addAuditLog(
        'granted',
        pluginId,
        normalizedPermissionId,
        grantedBy === 'trust' ? 'system' : grantedBy === 'auto' ? 'auto' : 'user'
      )
    })
  }

  /**
   * Revoke permission from plugin
   */
  async revoke(pluginId: string, permissionId: string): Promise<string[]> {
    const normalizedPermissionId = normalizePermissionId(permissionId)
    const candidates = getPermissionIdCandidates(normalizedPermissionId)

    return this.commitConditionalMutation('revoke', () => {
      const hasPersistentGrant = candidates.some((candidate) =>
        Boolean(this.data.grants[pluginId]?.[candidate])
      )
      const hasSessionGrant = candidates.some(
        (candidate) => this.sessionGrants[pluginId]?.has(candidate) ?? false
      )
      if (!hasPersistentGrant && !hasSessionGrant) {
        return { changed: false, result: [] }
      }

      const persistentGrants = this.data.grants[pluginId]
      const sessionGrants = this.sessionGrants[pluginId]
      for (const candidate of candidates) {
        if (persistentGrants) delete persistentGrants[candidate]
        sessionGrants?.delete(candidate)
      }
      if (persistentGrants && Object.keys(persistentGrants).length === 0) {
        delete this.data.grants[pluginId]
      }
      if (sessionGrants?.size === 0) {
        delete this.sessionGrants[pluginId]
      }

      this.addAuditLog('revoked', pluginId, normalizedPermissionId, 'user')
      return { changed: true, result: [normalizedPermissionId] }
    })
  }

  /**
   * Revoke all permissions for plugin
   */
  async revokeAll(pluginId: string): Promise<string[]> {
    return this.commitConditionalMutation('revokeAll', () => {
      const permissions = Array.from(
        new Set(
          [
            ...Object.keys(this.data.grants[pluginId] || {}),
            ...(this.sessionGrants[pluginId] || new Set<string>())
          ].map((permissionId) => normalizePermissionId(permissionId))
        )
      ).sort()
      if (permissions.length === 0) {
        return { changed: false, result: [] }
      }

      delete this.data.grants[pluginId]
      delete this.sessionGrants[pluginId]

      for (const permissionId of permissions) {
        this.addAuditLog('revoked', pluginId, permissionId, 'user', 'Revoked via "revoke all"')
      }
      return { changed: true, result: permissions }
    })
  }

  /**
   * Grant session-level permission (memory only, not persisted)
   */
  async grantSession(pluginId: string, permissionId: string): Promise<void> {
    const normalizedPermissionId = normalizePermissionId(permissionId)
    await this.commitPersistentMutation('grantSession', () => {
      if (!this.sessionGrants[pluginId]) {
        this.sessionGrants[pluginId] = new Set()
      }
      this.sessionGrants[pluginId].add(normalizedPermissionId)
      this.addAuditLog('granted', pluginId, normalizedPermissionId, 'user', 'Session-only grant')
    })
  }

  /**
   * Grant multiple session-level permissions
   */
  async grantSessionMultiple(pluginId: string, permissionIds: string[]): Promise<void> {
    await this.commitPersistentMutation('grantSessionMultiple', () => {
      if (!this.sessionGrants[pluginId]) {
        this.sessionGrants[pluginId] = new Set()
      }
      for (const permissionId of permissionIds) {
        const normalizedPermissionId = normalizePermissionId(permissionId)
        this.sessionGrants[pluginId].add(normalizedPermissionId)
        this.addAuditLog('granted', pluginId, normalizedPermissionId, 'user', 'Session-only grant')
      }
    })
  }

  /**
   * Check if plugin has session-level permission
   */
  hasSessionPermission(pluginId: string, permissionId: string): boolean {
    const candidates = getPermissionIdCandidates(permissionId)
    return candidates.some((candidate) => this.sessionGrants[pluginId]?.has(candidate) ?? false)
  }

  /**
   * Update declared permissions for a plugin (runtime memory state).
   */
  setDeclaredPermissions(
    pluginId: string,
    declared: { required?: string[]; optional?: string[] }
  ): void {
    const ids = [...(declared.required || []), ...(declared.optional || [])]
      .map((id) => normalizePermissionId(id))
      .filter(Boolean)
    this.declaredPermissions[pluginId] = new Set(ids)
  }

  /**
   * Clear declared permission snapshot for a plugin.
   */
  clearDeclaredPermissions(pluginId: string): void {
    delete this.declaredPermissions[pluginId]
  }

  /**
   * Check whether permission is declared by current plugin manifest.
   * Returns null when declaration info is unavailable.
   */
  private isPermissionDeclared(pluginId: string, permissionId: string): boolean | null {
    const declaredSet = this.declaredPermissions[pluginId]
    if (!declaredSet) return null
    const candidates = getPermissionIdCandidates(permissionId)
    return candidates.some((candidate) => declaredSet.has(candidate))
  }

  /**
   * Resolve runtime access state for a permission.
   */
  checkPermissionAccess(
    pluginId: string,
    permissionId: string,
    sdkapi?: number
  ): PermissionAccessState {
    const normalizedPermissionId = normalizePermissionId(permissionId)
    const candidates = getPermissionIdCandidates(normalizedPermissionId)

    const sdkGate = evaluatePermissionPluginSdkHardCutGate(pluginId, sdkapi)
    if (sdkGate.blocked) {
      return {
        allowed: false,
        reason: 'incompatible-sdk',
        hasHistoricalGrant: false
      }
    }

    const permissionDef = permissionRegistry.get(normalizedPermissionId)
    if (typeof permissionDef?.minSdkApi === 'number') {
      const resolvedSdk = resolveSdkApiVersion(sdkapi)
      if (resolvedSdk === undefined || resolvedSdk < permissionDef.minSdkApi) {
        return {
          allowed: false,
          reason: 'incompatible-sdk',
          hasHistoricalGrant: false
        }
      }
    }

    if (candidates.some((candidate) => DEFAULT_PERMISSIONS.includes(candidate))) {
      return {
        allowed: true,
        reason: 'default',
        hasHistoricalGrant: false
      }
    }

    const hasSessionGrant = this.hasSessionPermission(pluginId, normalizedPermissionId)
    const hasStoredGrant = candidates.some((candidate) =>
      Boolean(this.data.grants[pluginId]?.[candidate])
    )
    const declared = this.isPermissionDeclared(pluginId, normalizedPermissionId)

    if (declared === false) {
      return {
        allowed: false,
        reason: 'not-declared',
        hasHistoricalGrant: hasSessionGrant || hasStoredGrant
      }
    }

    if (hasSessionGrant || hasStoredGrant) {
      return {
        allowed: true,
        reason: 'granted',
        hasHistoricalGrant: false
      }
    }

    return {
      allowed: false,
      reason: 'not-granted',
      hasHistoricalGrant: false
    }
  }

  /**
   * Check if plugin has permission
   */
  hasPermission(pluginId: string, permissionId: string, sdkapi?: number): boolean {
    return this.checkPermissionAccess(pluginId, permissionId, sdkapi).allowed
  }

  /**
   * Get all permissions for a plugin
   */
  getPluginPermissions(pluginId: string): PermissionGrant[] {
    const pluginGrants = this.data.grants[pluginId]
    if (!pluginGrants) return []
    const normalizedMap = new Map<string, PermissionGrant>()
    for (const grant of Object.values(pluginGrants)) {
      const normalizedPermissionId = normalizePermissionId(grant.permissionId)
      const existing = normalizedMap.get(normalizedPermissionId)
      if (!existing || existing.grantedAt < grant.grantedAt) {
        normalizedMap.set(normalizedPermissionId, {
          ...grant,
          permissionId: normalizedPermissionId
        })
      }
    }
    return Array.from(normalizedMap.values())
  }

  /**
   * Get all plugin permissions
   */
  getAllPluginPermissions(): Record<string, PermissionGrant[]> {
    const result: Record<string, PermissionGrant[]> = {}
    for (const [pluginId, grants] of Object.entries(this.data.grants)) {
      result[pluginId] = Object.values(grants)
    }
    return result
  }

  /**
   * Get permission status for a plugin
   */
  getPluginPermissionStatus(
    pluginId: string,
    sdkapi: number | undefined,
    declared: { required: string[]; optional: string[] }
  ): PluginPermissionStatus {
    const grantedIds = this.getPluginPermissions(pluginId).map((g) => g.permissionId)
    return getPluginPermissionStatus(pluginId, sdkapi, declared, grantedIds)
  }

  /**
   * Get granted permission IDs for a plugin
   */
  getGrantedPermissionIds(pluginId: string): string[] {
    return this.getPluginPermissions(pluginId).map((g) => g.permissionId)
  }

  // ==================== Audit Log Methods ====================

  /**
   * Add an audit log entry
   */
  addAuditLog(
    action: AuditLogEntry['action'],
    pluginId: string,
    permissionId: string,
    triggeredBy: 'user' | 'auto' | 'system' | 'plugin' = 'system',
    reason?: string
  ): void {
    if (!this.data.auditLogs) {
      this.data.auditLogs = []
    }

    const context: Record<string, unknown> = { triggeredBy }
    if (reason) {
      context.reason = reason
    }

    const entry: AuditLogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      pluginId,
      action,
      permissionId,
      context
    }

    this.data.auditLogs.unshift(entry)

    // Keep only recent entries
    if (this.data.auditLogs.length > MAX_AUDIT_LOGS) {
      this.data.auditLogs = this.data.auditLogs.slice(0, MAX_AUDIT_LOGS)
    }
  }

  /**
   * Get audit logs with optional filters
   */
  getAuditLogs(options?: {
    pluginId?: string
    action?: AuditLogEntry['action']
    limit?: number
    offset?: number
  }): AuditLogEntry[] {
    let logs = this.data.auditLogs || []

    // Apply filters
    if (options?.pluginId) {
      logs = logs.filter((l) => l.pluginId === options.pluginId)
    }
    if (options?.action) {
      logs = logs.filter((l) => l.action === options.action)
    }

    // Apply pagination
    const offset = options?.offset || 0
    const limit = options?.limit || 50
    logs = logs.slice(offset, offset + limit)

    return logs
  }

  /**
   * Clear all audit logs
   */
  async clearAuditLogs(): Promise<void> {
    await this.commitPersistentMutation('clearAuditLogs', () => {
      this.data.auditLogs = []
    })
  }
}

export type { AuditLogEntry }
