import type { MainDatabase } from '../../db/db-write'
import { desc, eq, sql } from 'drizzle-orm'
import { scheduleDbWrite } from '../../db/db-write'
import { secretVaultAuditLogs, secretVaultEntries } from '../../db/schema'
import { databaseModule } from '../database'
import {
  SecretVaultError,
  SecretVaultErrorCode,
  type SecretVaultApprovalPolicy,
  type SecretVaultAuditAction,
  type SecretVaultAuditDecision,
  type SecretVaultAuditLogView,
  type SecretVaultAuditStatus,
  type SecretVaultCaller,
  type SecretVaultEntryRecord,
  type SecretVaultSensitivity,
  type SecretVaultStorageBackend
} from './types'

export interface SecretVaultAuditInsert {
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

export interface SecretVaultRepositoryOptions {
  getDb?: () => MainDatabase | null
  scheduleWrite?: <T>(label: string, op: () => Promise<T>) => Promise<T>
}

function mapEntryRow(row: typeof secretVaultEntries.$inferSelect): SecretVaultEntryRecord {
  return {
    id: row.id,
    keyName: row.keyName,
    label: row.label,
    sensitivity: row.sensitivity as SecretVaultSensitivity,
    approvalPolicy: row.approvalPolicy as SecretVaultApprovalPolicy,
    leaseTtlSeconds: row.leaseTtlSeconds,
    storageBackend: row.storageBackend as SecretVaultStorageBackend,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastUsedAt: row.lastUsedAt ?? null
  }
}

function parseKeyNamesJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function mapAuditRow(row: typeof secretVaultAuditLogs.$inferSelect): SecretVaultAuditLogView {
  return {
    id: row.id,
    callId: row.callId,
    caller: row.caller as SecretVaultCaller,
    action: row.action as SecretVaultAuditAction,
    keyNames: parseKeyNamesJson(row.keyNamesJson),
    decision: row.decision as SecretVaultAuditDecision,
    status: row.status as SecretVaultAuditStatus,
    errorCode: row.errorCode ?? null,
    durationMs: row.durationMs,
    createdAt: row.createdAt
  }
}

function clampPage(page: number): number {
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1
}

function clampPageSize(pageSize: number): number {
  if (!Number.isFinite(pageSize) || pageSize < 1) return 20
  return Math.min(100, Math.floor(pageSize))
}

/**
 * Single-writer SQLite repository for `secret_vault_entries` (metadata only)
 * and `secret_vault_audit_logs` (metadata + fixed error codes only).
 * All mutations flow exclusively through `scheduleDbWrite` on the primary lane.
 */
export class SecretVaultRepository {
  private readonly getDb: () => MainDatabase | null
  private readonly scheduleWrite: <T>(label: string, op: () => Promise<T>) => Promise<T>

  constructor(options: SecretVaultRepositoryOptions = {}) {
    this.getDb = options.getDb ?? (() => databaseModule.getDb())
    this.scheduleWrite =
      options.scheduleWrite ??
      ((label, op) => scheduleDbWrite(label, op, { priority: 'interactive' }))
  }

  private requireDb(): MainDatabase {
    const db = this.getDb()
    if (!db) {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Primary database is not initialized'
      )
    }
    return db
  }

  async getEntryByKeyName(keyName: string): Promise<SecretVaultEntryRecord | null> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(secretVaultEntries)
      .where(eq(secretVaultEntries.keyName, keyName))
      .limit(1)
    const row = rows[0]
    return row ? mapEntryRow(row) : null
  }

  async listAllEntries(): Promise<SecretVaultEntryRecord[]> {
    const db = this.requireDb()
    const rows = await db
      .select()
      .from(secretVaultEntries)
      .orderBy(desc(secretVaultEntries.updatedAt))
    return rows.map(mapEntryRow)
  }

  async listEntriesPage(
    page: number,
    pageSize: number
  ): Promise<{ items: SecretVaultEntryRecord[]; total: number; page: number; pageSize: number }> {
    const db = this.requireDb()
    const safePage = clampPage(page)
    const safePageSize = clampPageSize(pageSize)
    const offset = (safePage - 1) * safePageSize

    const [countRows, rows] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(secretVaultEntries),
      db
        .select()
        .from(secretVaultEntries)
        .orderBy(desc(secretVaultEntries.updatedAt))
        .limit(safePageSize)
        .offset(offset)
    ])

    return {
      items: rows.map(mapEntryRow),
      total: Number(countRows[0]?.count ?? 0),
      page: safePage,
      pageSize: safePageSize
    }
  }

  async countEntries(): Promise<number> {
    const db = this.requireDb()
    const rows = await db.select({ count: sql<number>`count(*)` }).from(secretVaultEntries)
    return Number(rows[0]?.count ?? 0)
  }

  async upsertEntry(record: SecretVaultEntryRecord): Promise<SecretVaultEntryRecord> {
    return await this.scheduleWrite('secret-vault:upsert-entry', async () => {
      const db = this.requireDb()
      await db
        .insert(secretVaultEntries)
        .values({
          id: record.id,
          keyName: record.keyName,
          label: record.label,
          sensitivity: record.sensitivity,
          approvalPolicy: record.approvalPolicy,
          leaseTtlSeconds: record.leaseTtlSeconds,
          storageBackend: record.storageBackend,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          lastUsedAt: record.lastUsedAt
        })
        .onConflictDoUpdate({
          target: secretVaultEntries.keyName,
          set: {
            label: record.label,
            sensitivity: record.sensitivity,
            approvalPolicy: record.approvalPolicy,
            leaseTtlSeconds: record.leaseTtlSeconds,
            storageBackend: record.storageBackend,
            updatedAt: record.updatedAt,
            lastUsedAt: record.lastUsedAt
          }
        })
      return record
    })
  }

  async touchLastUsed(keyName: string, lastUsedAt: number): Promise<void> {
    await this.scheduleWrite('secret-vault:touch-last-used', async () => {
      const db = this.requireDb()
      await db
        .update(secretVaultEntries)
        .set({ lastUsedAt })
        .where(eq(secretVaultEntries.keyName, keyName))
    })
  }

  async deleteEntry(keyName: string): Promise<SecretVaultEntryRecord | null> {
    return await this.scheduleWrite('secret-vault:delete-entry', async () => {
      const db = this.requireDb()
      const existing = await db
        .select()
        .from(secretVaultEntries)
        .where(eq(secretVaultEntries.keyName, keyName))
        .limit(1)
      const row = existing[0]
      if (!row) return null
      await db.delete(secretVaultEntries).where(eq(secretVaultEntries.keyName, keyName))
      return mapEntryRow(row)
    })
  }

  async clearAllEntries(): Promise<number> {
    return await this.scheduleWrite('secret-vault:clear-entries', async () => {
      const db = this.requireDb()
      const countRows = await db.select({ count: sql<number>`count(*)` }).from(secretVaultEntries)
      const count = Number(countRows[0]?.count ?? 0)
      await db.delete(secretVaultEntries)
      return count
    })
  }

  async appendAuditLog(entry: SecretVaultAuditInsert): Promise<void> {
    await this.scheduleWrite('secret-vault:append-audit', async () => {
      const db = this.requireDb()
      await db.insert(secretVaultAuditLogs).values({
        id: entry.id,
        callId: entry.callId,
        caller: entry.caller,
        action: entry.action,
        keyNamesJson: JSON.stringify(entry.keyNames),
        decision: entry.decision,
        status: entry.status,
        errorCode: entry.errorCode,
        durationMs: Math.max(0, Math.floor(entry.durationMs)),
        createdAt: entry.createdAt
      })
    })
  }

  async listAuditLogsPage(
    page: number,
    pageSize: number
  ): Promise<{ items: SecretVaultAuditLogView[]; total: number; page: number; pageSize: number }> {
    const db = this.requireDb()
    const safePage = clampPage(page)
    const safePageSize = clampPageSize(pageSize)
    const offset = (safePage - 1) * safePageSize

    const [countRows, rows] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(secretVaultAuditLogs),
      db
        .select()
        .from(secretVaultAuditLogs)
        .orderBy(desc(secretVaultAuditLogs.createdAt))
        .limit(safePageSize)
        .offset(offset)
    ])

    return {
      items: rows.map(mapAuditRow),
      total: Number(countRows[0]?.count ?? 0),
      page: safePage,
      pageSize: safePageSize
    }
  }

  async countAuditLogs(): Promise<number> {
    const db = this.requireDb()
    const rows = await db.select({ count: sql<number>`count(*)` }).from(secretVaultAuditLogs)
    return Number(rows[0]?.count ?? 0)
  }

  async clearAllAuditLogs(): Promise<number> {
    return await this.scheduleWrite('secret-vault:clear-audit', async () => {
      const db = this.requireDb()
      const countRows = await db
        .select({ count: sql<number>`count(*)` })
        .from(secretVaultAuditLogs)
      const count = Number(countRows[0]?.count ?? 0)
      await db.delete(secretVaultAuditLogs)
      return count
    })
  }
}
