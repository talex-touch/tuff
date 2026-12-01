// @vitest-environment jsdom
import type {
  SecretVaultAuditLogsPage,
  SecretVaultEntriesPage,
  SecretVaultUiState
} from '@talex-touch/utils/transport/sdk/domains/secret-vault'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

enableAutoUnmount(afterEach)

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true)
  }))
})

const appSettingMock = vi.hoisted(() => ({
  betaFeatures: {
    screenshot: false,
    voiceDictation: false,
    voiceQuickEdit: false,
    omniPanel: false,
    browserWorkspace: true,
    herdrRuntime: true,
    secretVault: true
  }
}))

const vaultSdkMock = vi.hoisted(() => ({
  getState: vi.fn(),
  listEntries: vi.fn(),
  upsertEntry: vi.fn(),
  deleteEntry: vi.fn(),
  listAuditLogs: vi.fn(),
  setKillSwitch: vi.fn(),
  unlockMaster: vi.fn(),
  lockMaster: vi.fn(),
  clearAll: vi.fn()
}))

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: reactive(appSettingMock)
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useSecretVaultSdk: () => vaultSdkMock
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    locale: { value: 'en-US' }
  })
}))

vi.mock('vue-sonner', () => ({
  toast: toastMock
}))

import SettingSecretVault from './SettingSecretVault.vue'

const BASE_STATE: SecretVaultUiState = {
  enabled: true,
  killSwitchActive: false,
  locked: true,
  masterPassphraseConfigured: true,
  bridgeRunning: true,
  bridgeEndpoint: 'http://127.0.0.1:43999',
  totalEntries: 2,
  totalAuditLogs: 1,
  touchIdAvailable: true
}

const ENTRIES_PAGE: SecretVaultEntriesPage = {
  page: 1,
  pageSize: 10,
  total: 12,
  items: [
    {
      id: 'entry-1',
      keyName: 'CF_API_TOKEN',
      label: 'Cloudflare Production',
      sensitivity: 'standard',
      approvalPolicy: 'always_ask',
      leaseTtlSeconds: 0,
      storageBackend: 'local-secret',
      hasValue: true,
      createdAt: 1_787_529_600_000,
      updatedAt: 1_787_529_600_000,
      lastUsedAt: null
    }
  ]
}

const AUDIT_PAGE: SecretVaultAuditLogsPage = {
  page: 1,
  pageSize: 10,
  total: 1,
  items: [
    {
      id: 'audit-1',
      callId: 'call-1',
      caller: 'mcp-host',
      action: 'run',
      keyNames: ['CF_API_TOKEN'],
      decision: 'approved',
      status: 'success',
      errorCode: null,
      durationMs: 42,
      createdAt: 1_787_529_600_000
    }
  ]
}

describe('SettingSecretVault', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    appSettingMock.betaFeatures.secretVault = true
    vaultSdkMock.getState.mockResolvedValue({ ...BASE_STATE })
    vaultSdkMock.listEntries.mockResolvedValue({ ...ENTRIES_PAGE })
    vaultSdkMock.listAuditLogs.mockResolvedValue({ ...AUDIT_PAGE })
    vaultSdkMock.upsertEntry.mockResolvedValue({ ok: true, entry: ENTRIES_PAGE.items[0] })
    vaultSdkMock.deleteEntry.mockResolvedValue({ ok: true })
    vaultSdkMock.setKillSwitch.mockResolvedValue({ ...BASE_STATE, killSwitchActive: true })
    vaultSdkMock.unlockMaster.mockImplementation(async () => {
      const unlocked = { ...BASE_STATE, locked: false }
      vaultSdkMock.getState.mockResolvedValue(unlocked)
      return { ok: true, state: unlocked }
    })
    vaultSdkMock.lockMaster.mockImplementation(async () => {
      const locked = { ...BASE_STATE, locked: true }
      vaultSdkMock.getState.mockResolvedValue(locked)
      return locked
    })
    vaultSdkMock.clearAll.mockResolvedValue({
      ok: true,
      clearedEntries: 1,
      clearedAuditLogs: 1
    })
  })

  it('renders nothing and calls zero SDK methods when betaFeatures.secretVault is false', async () => {
    appSettingMock.betaFeatures.secretVault = false
    const wrapper = mount(SettingSecretVault)
    await flushPromises()

    expect(wrapper.find('[data-testid="secret-vault-section"]').exists()).toBe(false)
    expect(vaultSdkMock.getState).not.toHaveBeenCalled()
    expect(vaultSdkMock.listEntries).not.toHaveBeenCalled()
  })

  it('renders paginated entries (set status only, zero plaintext) and audit table when enabled', async () => {
    const wrapper = mount(SettingSecretVault)
    await flushPromises()

    expect(wrapper.find('[data-testid="secret-vault-section"]').exists()).toBe(true)
    const row = wrapper.find('[data-testid="vault-row-CF_API_TOKEN"]')
    expect(row.exists()).toBe(true)
    expect(row.text()).toContain('CF_API_TOKEN')
    expect(row.text()).toContain('settings.secretVault.status.set')
    expect(wrapper.find('[data-testid="vault-audit-table"]').text()).toContain('mcp-host')
    expect(wrapper.find('[data-testid="vault-entries-pagination"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="vault-audit-pagination"]').exists()).toBe(true)
  })

  it('creates an entry and immediately clears transient password input, and drives Kill-Switch and master lock', async () => {
    const wrapper = mount(SettingSecretVault)
    await flushPromises()

    await wrapper.find('[data-testid="vault-add-entry-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="vault-entry-form"]').exists()).toBe(true)

    const keyInput = wrapper.find('[data-testid="vault-form-key-input"]')
    const valInput = wrapper.find('[data-testid="vault-form-value-input"]')
    await keyInput.setValue('OPENAI_API_KEY')
    await valInput.setValue('sk-transient-value-never-echoed')
    await flushPromises()
    await wrapper.find('[data-testid="vault-entry-form"]').trigger('submit')
    await flushPromises()

    expect(vaultSdkMock.upsertEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        keyName: 'OPENAI_API_KEY',
        value: 'sk-transient-value-never-echoed'
      })
    )
    expect(wrapper.html()).not.toContain('sk-transient-value-never-echoed')

    // Trigger Kill-Switch
    await wrapper.find('[data-testid="vault-kill-switch"]').trigger('click')
    await flushPromises()
    expect(vaultSdkMock.setKillSwitch).toHaveBeenCalledWith(true)

    // Unlock then lock master vault
    const passInput = wrapper.find('[data-testid="vault-passphrase-input"]')
    await passInput.setValue('super-secret-master-pass')
    await flushPromises()
    await wrapper.find('[data-testid="vault-unlock-btn"]').trigger('click')
    await flushPromises()
    expect(vaultSdkMock.unlockMaster).toHaveBeenCalledWith('super-secret-master-pass')
    expect(wrapper.html()).not.toContain('super-secret-master-pass')

    await wrapper.find('[data-testid="vault-lock-btn"]').trigger('click')
    await flushPromises()
    expect(vaultSdkMock.lockMaster).toHaveBeenCalledTimes(1)
  })
})
