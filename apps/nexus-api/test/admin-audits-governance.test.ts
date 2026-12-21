import { afterEach, describe, expect, it, vi } from 'vitest'
import adminAuditsExportHandler from '../server/api/admin/audits/export.get'
import adminAuditsGetHandler from '../server/api/admin/audits.get'
import adminMaintenanceRetentionHandler from '../server/api/admin/maintenance/retention.post'
import devicesListHandler from '../server/api/devices/index.get'
import handshakeHandler from '../server/api/v1/sync/handshake.post'
import pushHandler from '../server/api/v1/sync/push.post'
import {
  ADMIN_AUDIT_HASH_CHAIN_GENESIS,
  HIGH_RISK_AUDIT_ACTIONS,
  logAdminAudit,
  purgeExpiredAdminAudits,
  verifyAdminAuditHashChain,
  type HashChainedAdminAuditEntry,
} from '../server/utils/adminAuditStore'
import { createAppToken } from '../server/utils/auth'
import { revokeDevice, upsertDevice } from '../server/utils/authStore'
import {
  buildSessionCookieHeader,
  createSqliteD1Database,
  createTestEvent,
  seedTestUser,
} from './helpers/test-runtime'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('L120: Nexus Admin Audit Log API, Hash-Chain Export, High-Risk Alerts & Retention', () => {
  it('blocks unauthenticated (401) and non-admin (403) callers on /api/admin/audits and /export', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'regular-user@example.test', role: 'user' })
    const userCookie = await buildSessionCookieHeader({ userId: user.id, email: user.email, role: 'user' })

    // Unauthenticated -> 401
    await expect(adminAuditsGetHandler(createTestEvent({
      db,
      url: '/api/admin/audits',
    }))).rejects.toMatchObject({ statusCode: 401 })

    await expect(adminAuditsExportHandler(createTestEvent({
      db,
      url: '/api/admin/audits/export?format=json',
    }))).rejects.toMatchObject({ statusCode: 401 })

    // Non-admin -> 403
    await expect(adminAuditsGetHandler(createTestEvent({
      db,
      url: '/api/admin/audits',
      headers: { cookie: userCookie },
    }))).rejects.toMatchObject({ statusCode: 403 })

    await expect(adminAuditsExportHandler(createTestEvent({
      db,
      url: '/api/admin/audits/export?format=csv',
      headers: { cookie: userCookie },
    }))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('filters and paginates admin audits by action, targetType, adminUserId, search, and from/to window', async () => {
    const db = createSqliteD1Database()
    const adminA = await seedTestUser(db, { email: 'admin-a@example.test', name: 'Alice Admin', role: 'admin' })
    const adminB = await seedTestUser(db, { email: 'admin-b@example.test', name: 'Bob Admin', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: adminA.id, email: adminA.email, role: 'admin' })

    await logAdminAudit(createTestEvent({ db }), {
      adminUserId: adminA.id,
      action: 'user.role.update',
      targetType: 'user',
      targetId: 'u-100',
      targetLabel: 'charlie@example.test',
      metadata: { nextRole: 'admin' },
    })
    await logAdminAudit(createTestEvent({ db }), {
      adminUserId: adminA.id,
      action: 'ai.provider.create',
      targetType: 'ai_provider',
      targetId: 'prov-1',
      targetLabel: 'OpenAI Primary',
      metadata: { vendor: 'openai' },
    })
    await logAdminAudit(createTestEvent({ db }), {
      adminUserId: adminB.id,
      action: 'plugin.scan_waiver.create',
      targetType: 'plugin_scan_waiver',
      targetId: 'waiver-1',
      targetLabel: 'native-helper',
      metadata: { ruleId: 'PLUGIN_SCAN_NATIVE_BINARY' },
    })

    // Assign deterministic created_at timestamps for window filtering
    db.sqlite.prepare(`UPDATE admin_audits SET created_at = '2026-12-01T10:00:00.000Z' WHERE action = 'user.role.update'`).run()
    db.sqlite.prepare(`UPDATE admin_audits SET created_at = '2026-12-10T10:00:00.000Z' WHERE action = 'ai.provider.create'`).run()
    db.sqlite.prepare(`UPDATE admin_audits SET created_at = '2026-12-20T10:00:00.000Z' WHERE action = 'plugin.scan_waiver.create'`).run()

    // Pagination page=1 limit=2
    const page1 = await adminAuditsGetHandler(createTestEvent({
      db,
      url: '/api/admin/audits?page=1&limit=2',
      headers: { cookie: adminCookie },
    }))
    expect(page1.audits).toHaveLength(2)
    expect(page1.pagination).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 })
    expect(page1.audits[0]?.action).toBe('plugin.scan_waiver.create')

    // Action + adminUserId filter
    const byAction = await adminAuditsGetHandler(createTestEvent({
      db,
      url: `/api/admin/audits?action=user.role.update&adminUserId=${encodeURIComponent(adminA.id)}`,
      headers: { cookie: adminCookie },
    }))
    expect(byAction.audits).toHaveLength(1)
    expect(byAction.audits[0]?.targetLabel).toBe('charlie@example.test')

    // TargetType + search filter
    const bySearch = await adminAuditsGetHandler(createTestEvent({
      db,
      url: '/api/admin/audits?targetType=ai_provider&search=OpenAI',
      headers: { cookie: adminCookie },
    }))
    expect(bySearch.audits).toHaveLength(1)
    expect(bySearch.audits[0]?.targetId).toBe('prov-1')

    // Date range filter
    const byRange = await adminAuditsGetHandler(createTestEvent({
      db,
      url: '/api/admin/audits?from=2026-12-05T00:00:00.000Z&to=2026-12-15T00:00:00.000Z',
      headers: { cookie: adminCookie },
    }))
    expect(byRange.audits).toHaveLength(1)
    expect(byRange.audits[0]?.action).toBe('ai.provider.create')

    // Invalid time range -> 400
    await expect(adminAuditsGetHandler(createTestEvent({
      db,
      url: '/api/admin/audits?from=2026-12-20T00:00:00.000Z&to=2026-12-01T00:00:00.000Z',
      headers: { cookie: adminCookie },
    }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('exports tamper-evident SHA-256 hash-chained JSON & CSV with zero secret leakage and detects tampering', async () => {
    const db = createSqliteD1Database()
    const admin = await seedTestUser(db, { email: 'export-admin@example.test', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    await logAdminAudit(createTestEvent({ db }), {
      adminUserId: admin.id,
      action: 'ai.provider.create',
      targetType: 'ai_provider',
      targetId: 'prov-secret-test',
      targetLabel: 'Provider',
      metadata: {
        apiKey: 'sk-live-SUPERSECRETNEVEREXPORT123456',
        nested: { password: 'plain-password-canary', token: 'ghp_NeverExportCanaryToken99999999' },
        safeField: 'visible-value',
      },
    })
    await logAdminAudit(createTestEvent({ db }), {
      adminUserId: admin.id,
      action: 'user.role.update',
      targetType: 'user',
      targetId: 'u-2',
      targetLabel: 'target@example.test',
      metadata: { previousRole: 'user', nextRole: 'admin' },
    })

    // JSON export
    const jsonEvent = createTestEvent({
      db,
      url: '/api/admin/audits/export?format=json',
      headers: { cookie: adminCookie },
    })
    const exportedJson = await adminAuditsExportHandler(jsonEvent) as {
      algorithm: string
      genesisHash: string
      headHash: string
      total: number
      entries: HashChainedAdminAuditEntry[]
    }

    expect(exportedJson.algorithm).toBe('SHA-256')
    expect(exportedJson.genesisHash).toBe(ADMIN_AUDIT_HASH_CHAIN_GENESIS)
    expect(exportedJson.total).toBe(2)
    expect(jsonEvent.node.res.getHeader('x-audit-chain-head')).toBe(exportedJson.headHash)

    // Zero secret/credential leakage in JSON export
    const serializedJson = JSON.stringify(exportedJson)
    expect(serializedJson).not.toContain('sk-live-SUPERSECRETNEVEREXPORT123456')
    expect(serializedJson).not.toContain('plain-password-canary')
    expect(serializedJson).not.toContain('ghp_NeverExportCanaryToken99999999')
    expect(serializedJson).toContain('visible-value')

    // Untampered chain verifies cleanly
    const verified = verifyAdminAuditHashChain(exportedJson.entries, exportedJson.genesisHash)
    expect(verified).toEqual({
      valid: true,
      checkedCount: 2,
      headHash: exportedJson.headHash,
    })

    // Tampering entry 0 action immediately breaks verification at index 0
    const tamperedAction = exportedJson.entries.map((entry, idx) =>
      idx === 0 ? { ...entry, action: 'forged.action' } : entry,
    )
    expect(verifyAdminAuditHashChain(tamperedAction)).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
    })

    // Deleting entry 0 breaks chain link at index 0
    expect(verifyAdminAuditHashChain(exportedJson.entries.slice(1))).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
    })

    // CSV export
    const csvEvent = createTestEvent({
      db,
      url: '/api/admin/audits/export?format=csv',
      headers: { cookie: adminCookie },
    })
    const csvContent = await adminAuditsExportHandler(csvEvent) as string
    expect(String(csvEvent.node.res.getHeader('content-type'))).toContain('text/csv')
    expect(csvContent).toContain('chain_index,id,created_at,admin_user_id')
    expect(csvContent).toContain(exportedJson.headHash)
    expect(csvContent).not.toContain('sk-live-SUPERSECRETNEVEREXPORT123456')

    // Invalid format -> 400
    await expect(adminAuditsExportHandler(createTestEvent({
      db,
      url: '/api/admin/audits/export?format=xml',
      headers: { cookie: adminCookie },
    }))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('dispatches bounded fail-soft webhook alerts on HIGH_RISK_AUDIT_ACTIONS and skips low-risk actions', async () => {
    const db = createSqliteD1Database()
    const admin = await seedTestUser(db, { email: 'alert-admin@example.test', role: 'admin' })

    expect(HIGH_RISK_AUDIT_ACTIONS.has('user.role.update')).toBe(true)
    expect(HIGH_RISK_AUDIT_ACTIONS.has('admin.bootstrap.promote')).toBe(true)
    expect(HIGH_RISK_AUDIT_ACTIONS.has('plugin.scan-waiver.create')).toBe(true)
    expect(HIGH_RISK_AUDIT_ACTIONS.has('user.deletion.execute')).toBe(true)

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )

    // Low-risk action does NOT trigger webhook
    await logAdminAudit(createTestEvent({
      db,
      env: {
        ADMIN_AUDIT_ALERT_WEBHOOK_URL: 'https://alerts.example.com/hooks/audit',
        ADMIN_AUDIT_ALERT_WEBHOOK_SECRET: 'hmac-webhook-secret',
      },
    }), {
      adminUserId: admin.id,
      action: 'exchange.rates.refresh',
      targetType: 'exchange',
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    // High-risk action fires webhook with HMAC signature and sanitized payload
    await logAdminAudit(createTestEvent({
      db,
      env: {
        ADMIN_AUDIT_ALERT_WEBHOOK_URL: 'https://alerts.example.com/hooks/audit',
        ADMIN_AUDIT_ALERT_WEBHOOK_SECRET: 'hmac-webhook-secret',
      },
    }), {
      adminUserId: admin.id,
      action: 'user.role.update',
      targetType: 'user',
      targetId: 'u-9',
      metadata: { nextRole: 'admin', secret: 'never-send-in-webhook' },
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [calledUrl, init] = fetchSpy.mock.calls[0]!
    expect(calledUrl).toBe('https://alerts.example.com/hooks/audit')
    const headers = init?.headers as Record<string, string>
    expect(headers['x-tuff-audit-action']).toBe('user.role.update')
    expect(headers['x-tuff-audit-signature']).toMatch(/^sha256=[a-f0-9]{64}$/)
    expect(String(init?.body)).not.toContain('never-send-in-webhook')

    // Failing webhook is fail-soft and never fails logAdminAudit
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchSpy.mockRejectedValueOnce(new Error('WEBHOOK_DOWN'))
    await expect(logAdminAudit(createTestEvent({
      db,
      env: {
        ADMIN_AUDIT_ALERT_WEBHOOK_URL: 'https://alerts.example.com/hooks/audit',
      },
    }), {
      adminUserId: admin.id,
      action: 'user.deletion.execute',
      targetType: 'user',
      targetId: 'u-10',
    })).resolves.toBeUndefined()
    expect(warnSpy).toHaveBeenCalled()
  })

  it('enforces strict created_at < cutoff boundary in purgeExpiredAdminAudits and retention endpoint', async () => {
    const db = createSqliteD1Database()
    const admin = await seedTestUser(db, { email: 'retention-audit-admin@example.test', role: 'admin' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })

    const cutoff = '2026-06-01T00:00:00.000Z'

    for (const entry of [
      { id: 'audit-old', createdAt: '2026-05-31T23:59:59.999Z', action: 'exchange.rates.refresh' },
      { id: 'audit-exact', createdAt: cutoff, action: 'exchange.rates.refresh' },
      { id: 'audit-new', createdAt: '2026-06-01T00:00:00.001Z', action: 'exchange.rates.refresh' },
    ]) {
      await logAdminAudit(createTestEvent({ db }), {
        adminUserId: admin.id,
        action: entry.action,
        targetId: entry.id,
      })
      db.sqlite.prepare(`UPDATE admin_audits SET created_at = ? WHERE target_id = ?`).run(entry.createdAt, entry.id)
    }

    // Dry-run matches strictly 1 (< cutoff), deletes 0
    const dry = await purgeExpiredAdminAudits(createTestEvent({ db }), cutoff, { dryRun: true })
    expect(dry).toMatchObject({ table: 'admin_audits', matched: 1, deleted: 0, remainingAfterBatch: 1 })

    // Live purge deletes strictly created_at < cutoff; equality & newer survive
    const live = await purgeExpiredAdminAudits(createTestEvent({ db }), cutoff, { dryRun: false })
    expect(live).toMatchObject({ table: 'admin_audits', matched: 1, deleted: 1, remainingAfterBatch: 0 })

    const remaining = db.sqlite.prepare(`SELECT target_id FROM admin_audits ORDER BY created_at ASC`).all() as Array<{ target_id: string }>
    expect(remaining.map(r => r.target_id)).toEqual(['audit-exact', 'audit-new'])

    // Wired into POST /api/admin/maintenance/retention (old row purged, recent row preserved)
    db.sqlite.prepare(`UPDATE admin_audits SET created_at = '2024-01-01T00:00:00.000Z' WHERE target_id = 'audit-exact'`).run()
    db.sqlite.prepare(`UPDATE admin_audits SET created_at = ? WHERE target_id = 'audit-new'`).run(new Date().toISOString())
    const retRes = await adminMaintenanceRetentionHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/admin/maintenance/retention',
      headers: { cookie: adminCookie },
      body: { dryRun: false, auditRetentionDays: 30 },
    }))
    expect(retRes.result.adminAudits.deleted).toBe(1)
  })

  it('enriches /api/devices with per-device sync health, cursor, quota share, and eviction reason', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'device-health@example.test', role: 'user' })
    const userCookie = await buildSessionCookieHeader({ userId: user.id, email: user.email, role: 'user' })
    const activeDeviceId = 'dev-health-1'
    const revokedDeviceId = 'dev-health-2'

    await upsertDevice(createTestEvent({ db }), user.id, activeDeviceId, { deviceName: 'Work MacBook', platform: 'darwin' })
    await upsertDevice(createTestEvent({ db }), user.id, revokedDeviceId, { deviceName: 'Old Linux Box', platform: 'linux' })

    const appToken = await createAppToken(createTestEvent({ db }), user.id, { deviceId: activeDeviceId })
    const hs = await handshakeHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/v1/sync/handshake',
      headers: { authorization: `Bearer ${appToken}`, 'x-device-id': activeDeviceId },
      body: {},
    }))
    await pushHandler(createTestEvent({
      db,
      method: 'POST',
      url: '/api/v1/sync/push',
      headers: {
        authorization: `Bearer ${appToken}`,
        'x-device-id': activeDeviceId,
        'x-sync-token': hs.sync_token,
      },
      body: {
        items: [
          {
            item_id: 'storage::app-setting.ini',
            type: 'storage.snapshot',
            schema_version: 1,
            payload_enc: 'enc:v1:sample',
            payload_size: 2048,
            updated_at: new Date().toISOString(),
            op_seq: 1,
            op_hash: 'h1',
            op_type: 'upsert',
          },
        ],
      },
    }))
    await revokeDevice(createTestEvent({ db }), user.id, revokedDeviceId)

    const devices = await devicesListHandler(createTestEvent({
      db,
      url: '/api/devices',
      headers: { cookie: userCookie },
    })) as unknown as Array<Record<string, unknown>>

    const active = devices.find(d => d.id === activeDeviceId)
    const revoked = devices.find(d => d.id === revokedDeviceId)
    expect(active).toMatchObject({
      syncStatus: 'healthy',
      syncCursor: 1,
      evictionReason: null,
    })
    expect(active?.lastSyncedAt).toBeTruthy()
    expect(Number(active?.quotaUsedBytes)).toBeGreaterThan(0)
    expect(Number(active?.quotaLimitBytes)).toBeGreaterThan(0)

    expect(revoked).toMatchObject({
      syncStatus: 'evicted',
      evictionReason: 'revoked_or_evicted',
    })
  })
})
