import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import AdminAuditsView from '@/views/admin/AdminAuditsView.vue'

const { listAdminAuditsMock, exportAdminAuditsMock } = vi.hoisted(() => ({
  listAdminAuditsMock: vi.fn(),
  exportAdminAuditsMock: vi.fn(),
}))

vi.mock('@/api/endpoints', () => ({
  consoleApi: {
    listAdminAudits: listAdminAuditsMock,
    exportAdminAudits: exportAdminAuditsMock,
  },
}))

describe('AdminAuditsView (L120)', () => {
  beforeEach(() => {
    listAdminAuditsMock.mockReset()
    exportAdminAuditsMock.mockReset()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-url'),
      revokeObjectURL: vi.fn(),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('renders paginated audit rows with high-risk badge and supports hash-chained JSON & CSV export', async () => {
    listAdminAuditsMock.mockResolvedValue({
      audits: [
        {
          id: 'aud-1',
          adminUserId: 'admin-1',
          adminName: 'Root Admin',
          adminEmail: 'root@tuff.dev',
          action: 'user.role.update',
          targetType: 'user',
          targetId: 'u-42',
          targetLabel: 'alice@tuff.dev',
          metadata: { nextRole: 'admin' },
          ip: '203.0.113.10',
          userAgent: 'Vitest',
          createdAt: '2026-12-21T10:00:00.000Z',
        },
        {
          id: 'aud-2',
          adminUserId: 'admin-1',
          adminName: 'Root Admin',
          adminEmail: 'root@tuff.dev',
          action: 'exchange.rates.refresh',
          targetType: 'exchange',
          targetId: null,
          targetLabel: 'USD',
          metadata: { source: 'cron' },
          ip: '203.0.113.11',
          userAgent: 'Vitest',
          createdAt: '2026-12-21T09:00:00.000Z',
        },
      ],
      pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
    })

    exportAdminAuditsMock
      .mockResolvedValueOnce({
        schema: 'tuff.nexus.admin-audit-export.v1',
        algorithm: 'SHA-256',
        genesisHash: '0'.repeat(64),
        headHash: 'a'.repeat(64),
        exportedAt: '2026-12-21T10:05:00.000Z',
        total: 2,
        entries: [],
      })
      .mockResolvedValueOnce('chain_index,id\n0,aud-1\n1,aud-2')

    const wrapper = mount(AdminAuditsView, {
      global: { plugins: [i18n] },
    })

    await vi.waitFor(() => {
      expect(listAdminAuditsMock).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).toContain('user.role.update')
    })

    expect(wrapper.text()).toContain('Root Admin')
    expect(wrapper.text()).toContain('alice@tuff.dev')
    expect(wrapper.text()).toContain('High risk')
    expect(wrapper.text()).toContain('203.0.113.10')

    // Trigger JSON export and assert SHA-256 chain head banner appears
    const buttons = wrapper.findAll('button')
    const jsonBtn = buttons.find(b => b.text().includes('Export JSON'))
    const csvBtn = buttons.find(b => b.text().includes('Export CSV'))
    expect(jsonBtn).toBeDefined()
    expect(csvBtn).toBeDefined()

    await jsonBtn!.trigger('click')
    await vi.waitFor(() => {
      expect(exportAdminAuditsMock).toHaveBeenCalledWith(expect.objectContaining({ format: 'json' }))
      expect(wrapper.text()).toContain('a'.repeat(64))
    })

    await csvBtn!.trigger('click')
    await vi.waitFor(() => {
      expect(exportAdminAuditsMock).toHaveBeenCalledWith(expect.objectContaining({ format: 'csv' }))
    })
  })

  it('surfaces load error when audit listing fails', async () => {
    listAdminAuditsMock.mockRejectedValueOnce(new Error('Admin permission required.'))

    const wrapper = mount(AdminAuditsView, {
      global: { plugins: [i18n] },
    })

    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('Admin permission required.')
    })
  })
})
