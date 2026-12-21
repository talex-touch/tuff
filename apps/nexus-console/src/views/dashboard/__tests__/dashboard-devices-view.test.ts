import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import DashboardDevicesView from '@/views/dashboard/DashboardDevicesView.vue'

const { listDevicesMock, renameDeviceMock, trustDeviceMock, revokeDeviceMock } = vi.hoisted(() => ({
  listDevicesMock: vi.fn(),
  renameDeviceMock: vi.fn(),
  trustDeviceMock: vi.fn(),
  revokeDeviceMock: vi.fn(),
}))

vi.mock('@/api/endpoints', () => ({
  consoleApi: {
    listDevices: listDevicesMock,
    renameDevice: renameDeviceMock,
    trustDevice: trustDeviceMock,
    revokeDevice: revokeDeviceMock,
  },
}))

describe('DashboardDevicesView sync health & quota governance (L120)', () => {
  beforeEach(() => {
    listDevicesMock.mockReset()
    renameDeviceMock.mockReset()
    trustDeviceMock.mockReset()
    revokeDeviceMock.mockReset()
  })

  it('renders per-device sync health badge, cursor, lastSyncedAt, quota share, and eviction reason', async () => {
    listDevicesMock.mockResolvedValue([
      {
        id: 'dev-1',
        deviceName: 'MacBook Pro M4',
        platform: 'darwin',
        trusted: true,
        lastSeenAt: '2026-12-21T10:00:00.000Z',
        lastSyncedAt: '2026-12-21T09:55:00.000Z',
        syncCursor: 42,
        syncStatus: 'healthy',
        syncErrorCode: null,
        quotaUsedBytes: 262_144,
        quotaLimitBytes: 1_048_576,
        quotaSharePercent: 25,
        evictionReason: null,
      },
      {
        id: 'dev-2',
        deviceName: 'Old Workstation',
        platform: 'linux',
        trusted: false,
        revokedAt: '2026-12-20T08:00:00.000Z',
        lastSeenAt: '2026-12-19T08:00:00.000Z',
        lastSyncedAt: null,
        syncCursor: 11,
        syncStatus: 'evicted',
        syncErrorCode: 'QUOTA_DEVICE_EXCEEDED',
        quotaUsedBytes: 0,
        quotaLimitBytes: 1_048_576,
        quotaSharePercent: 0,
        evictionReason: 'QUOTA_DEVICE_EXCEEDED',
      },
    ])
    trustDeviceMock.mockResolvedValue({ success: true })

    const wrapper = mount(DashboardDevicesView, {
      global: { plugins: [i18n] },
    })

    await vi.waitFor(() => {
      expect(listDevicesMock).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).toContain('MacBook Pro M4')
    })

    const text = wrapper.text()
    expect(text).toContain('Healthy')
    expect(text).toContain('Cursor #42')
    expect(text).toContain('256 KB (25.0%)')
    expect(text).toContain('Old Workstation')
    expect(text).toContain('Evicted')
    expect(text).toContain('QUOTA_DEVICE_EXCEEDED')
    expect(text).toContain('Never synced')

    // Toggle trust action triggers API and refreshes
    const toggleBtn = wrapper.findAll('button').find(b => b.text().includes('Toggle trust'))
    expect(toggleBtn).toBeDefined()
    await toggleBtn!.trigger('click')
    await vi.waitFor(() => {
      expect(trustDeviceMock).toHaveBeenCalledWith({ deviceId: 'dev-1', trusted: false })
    })
  })
})
