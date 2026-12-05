// @vitest-environment jsdom
import type { ITouchPlugin } from '@talex-touch/utils/plugin'
import { CURRENT_SDK_VERSION } from '@talex-touch/utils/plugin'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PluginPermissions from './PluginPermissions.vue'

const mocks = vi.hoisted(() => ({
  permissionSdk: {
    getStatus: vi.fn(),
    grant: vi.fn(),
    revoke: vi.fn(),
    grantMultiple: vi.fn(),
    revokeAll: vi.fn()
  },
  pluginSdk: {
    inspectSecretCleanup: vi.fn(),
    executeSecretCleanup: vi.fn()
  },
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn()
  },
  logger: {
    error: vi.fn(),
    warn: vi.fn()
  }
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  usePermissionSdk: () => mocks.permissionSdk
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: { value: 'en-US' },
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('vue-sonner', () => ({
  toast: mocks.toast
}))

vi.mock('~/modules/sdk/plugin-sdk', () => ({
  pluginSDK: mocks.pluginSdk
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => mocks.logger
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    name: 'TxButton',
    props: ['disabled', 'variant'],
    emits: ['click'],
    template:
      '<button type="button" :disabled="disabled" @click="$emit(\'click\', $event)"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/empty', () => ({
  TxEmpty: { name: 'TxEmpty', template: '<div />' }
}))

vi.mock('@talex-touch/tuffex/tag', () => ({
  TxTag: { name: 'TxTag', template: '<span><slot /></span>' }
}))

vi.mock('@talex-touch/tuffex/spinner', () => ({
  TxSpinner: { name: 'TxSpinner', template: '<span />' }
}))

vi.mock('~/components/tuff/TuffGroupBlock.vue', () => ({
  default: { name: 'TuffGroupBlock', template: '<section><slot /></section>' }
}))

vi.mock('~/components/tuff/TuffBlockLine.vue', () => ({
  default: {
    name: 'TuffBlockLine',
    props: ['title'],
    template: '<div><span>{{ title }}</span><slot name="description" /></div>'
  }
}))

vi.mock('~/components/tuff/TuffBlockSlot.vue', () => ({
  default: { name: 'TuffBlockSlot', template: '<div><slot /></div>' }
}))

vi.mock('~/components/tuff/TuffBlockSwitch.vue', () => ({
  default: {
    name: 'TuffBlockSwitch',
    props: ['modelValue', 'title', 'disabled'],
    emits: ['change'],
    template:
      '<button type="button" :data-switch-title="title" :disabled="disabled" @click="$emit(\'change\', !modelValue)">{{ title }}</button>'
  }
}))

vi.mock('./PluginSearchProviders.vue', () => ({
  default: { name: 'PluginSearchProviders', template: '<div />' }
}))

function createPlugin(): ITouchPlugin {
  return {
    name: 'thirdparty-demo',
    version: '1.0.0',
    sdkapi: CURRENT_SDK_VERSION,
    declaredPermissions: {
      required: ['storage.plugin'],
      optional: ['fs.read']
    },
    issues: []
  } as unknown as ITouchPlugin
}

function createSummary(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    pluginName: 'thirdparty-demo',
    credentialsCount: 2,
    storageSecretCount: 1,
    preferenceSecretCount: 1,
    vaultBindingCount: 3,
    storageFileCount: 4,
    storageTotalBytes: 2048,
    tempItemCount: 2,
    tempTotalBytes: 512,
    hasSensitiveData: true,
    hasAnyCleanupTargets: true,
    ...overrides
  }
}

function mountPermissions(): VueWrapper {
  return mount(PluginPermissions, {
    attachTo: document.body,
    props: { plugin: createPlugin() }
  })
}

describe('PluginPermissions secret cleanup UI closure', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.permissionSdk.getStatus.mockResolvedValue({
      pluginId: 'thirdparty-demo',
      sdkapi: CURRENT_SDK_VERSION,
      enforcePermissions: true,
      required: ['storage.plugin'],
      optional: ['fs.read'],
      granted: ['storage.plugin', 'fs.read'],
      deprecatedGranted: [],
      outdatedByAppUpdate: [],
      outdatedByPluginChange: [],
      denied: [],
      missingRequired: []
    })
    mocks.permissionSdk.revokeAll.mockResolvedValue({ success: true })
    mocks.permissionSdk.revoke.mockResolvedValue({ success: true })
    mocks.pluginSdk.inspectSecretCleanup.mockResolvedValue(createSummary())
    mocks.pluginSdk.executeSecretCleanup.mockResolvedValue({
      success: true,
      pluginName: 'thirdparty-demo',
      trigger: 'permission-revoke',
      removedCredentials: 2,
      removedVaultBindings: 3,
      clearedTempItems: 2,
      clearedStorage: false,
      closedSqlite: true,
      verifiedClean: true,
      residualSummary: createSummary({
        credentialsCount: 0,
        storageSecretCount: 0,
        preferenceSecretCount: 0,
        vaultBindingCount: 0,
        tempItemCount: 0,
        hasSensitiveData: false,
        hasAnyCleanupTargets: false
      })
    })
  })

  afterEach(() => {
    document.body.replaceChildren()
  })

  it('displays credential/vault/temp counts and runs revoke-all with verified secret cleanup on confirmation', async () => {
    const wrapper = mountPermissions()
    await flushPromises()

    expect(wrapper.get('[data-testid="plugin-permissions-secret-summary"]').text()).toContain(
      '"credentials":2'
    )
    expect(wrapper.get('[data-testid="plugin-permissions-secret-summary"]').text()).toContain(
      '"vaultBindings":3'
    )

    await wrapper.get('[data-testid="plugin-permissions-revoke-all"]').trigger('click')
    await flushPromises()

    const dialog = wrapper.get('[data-testid="plugin-permission-revoke-dialog"]')
    expect(dialog.attributes('role')).toBe('dialog')
    expect(
      (wrapper.get('[data-testid="plugin-revoke-cleanup-secrets"]').element as HTMLInputElement)
        .checked
    ).toBe(true)
    expect(
      (wrapper.get('[data-testid="plugin-revoke-clear-storage"]').element as HTMLInputElement)
        .checked
    ).toBe(false)

    await wrapper.get('[data-testid="plugin-revoke-confirm"]').trigger('click')
    await flushPromises()

    expect(mocks.permissionSdk.revokeAll).toHaveBeenCalledWith({ pluginId: 'thirdparty-demo' })
    expect(mocks.pluginSdk.executeSecretCleanup).toHaveBeenCalledWith({
      pluginName: 'thirdparty-demo',
      trigger: 'permission-revoke',
      clearCredentials: true,
      clearVaultBindings: true,
      clearTempFiles: true,
      clearStorage: false
    })
    expect(mocks.toast.success).toHaveBeenCalledWith(
      expect.stringContaining('plugin.permissions.secretCleanup.success')
    )
    expect(wrapper.find('[data-testid="plugin-permission-revoke-dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('prompts for secret cleanup when revoking storage.plugin and allows cancelling via Escape with zero mutations', async () => {
    const wrapper = mountPermissions()
    await flushPromises()

    const storageToggle = wrapper.get('button[data-switch-title="storage.plugin"]')
    await storageToggle.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="plugin-permission-revoke-dialog"]').exists()).toBe(true)
    const dialog = wrapper.get('[data-testid="plugin-permission-revoke-dialog"]')

    await dialog.trigger('keydown', { key: 'Escape' })
    await flushPromises()

    expect(wrapper.find('[data-testid="plugin-permission-revoke-dialog"]').exists()).toBe(false)
    expect(mocks.permissionSdk.revoke).not.toHaveBeenCalled()
    expect(mocks.pluginSdk.executeSecretCleanup).not.toHaveBeenCalled()

    // Re-open and confirm with storage cleanup enabled
    await storageToggle.trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="plugin-revoke-clear-storage"]').setValue(true)
    await wrapper.get('[data-testid="plugin-revoke-confirm"]').trigger('click')
    await flushPromises()

    expect(mocks.permissionSdk.revoke).toHaveBeenCalledWith({
      pluginId: 'thirdparty-demo',
      permissionId: 'storage.plugin'
    })
    expect(mocks.pluginSdk.executeSecretCleanup).toHaveBeenCalledWith({
      pluginName: 'thirdparty-demo',
      trigger: 'permission-revoke',
      clearCredentials: true,
      clearVaultBindings: true,
      clearTempFiles: true,
      clearStorage: true
    })
    wrapper.unmount()
  })

  it('warns and keeps dialog open when secret cleanup detects residuals', async () => {
    mocks.pluginSdk.executeSecretCleanup.mockResolvedValueOnce({
      success: false,
      pluginName: 'thirdparty-demo',
      trigger: 'manual',
      removedCredentials: 1,
      removedVaultBindings: 0,
      clearedTempItems: 0,
      clearedStorage: false,
      closedSqlite: true,
      verifiedClean: false,
      residualSummary: createSummary({ credentialsCount: 1 }),
      code: 'PLUGIN_SECRET_CLEANUP_RESIDUAL_DETECTED'
    })

    const wrapper = mountPermissions()
    await flushPromises()

    await wrapper.get('[data-testid="plugin-permissions-clean-secrets"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="plugin-revoke-confirm"]').trigger('click')
    await flushPromises()

    expect(mocks.toast.warning).toHaveBeenCalledWith(
      'plugin.permissions.secretCleanup.partialFailure'
    )
    expect(wrapper.get('[data-testid="plugin-revoke-status"]').text()).toBe(
      'plugin.permissions.secretCleanup.partialFailure'
    )
    expect(wrapper.find('[data-testid="plugin-permission-revoke-dialog"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
