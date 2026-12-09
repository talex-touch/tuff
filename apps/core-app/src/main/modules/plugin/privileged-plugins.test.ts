import { describe, expect, it } from 'vitest'
import {
  HOST_CAPABILITY_PERMISSIONS,
  IN_PROCESS_WIDGET_PERMISSION_ID,
  isHostCapabilityPermitted,
  isPrivilegedPluginFor,
  PRIVILEGED_PLUGIN_CAPABILITIES,
  PRIVILEGED_PLUGIN_NAMES,
  privilegedPluginFor,
  SYSTEM_ACTION_PLUGIN_NAMES,
  TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES
} from '../../../shared/privileged-plugins'

describe('host capability permission policy (SDK 261130 unbundled)', () => {
  it('leaves PRIVILEGED_PLUGIN_NAMES and TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES empty (permission-gated)', () => {
    expect(PRIVILEGED_PLUGIN_NAMES).toEqual([])
    expect(TRUSTED_IN_PROCESS_WIDGET_PLUGIN_NAMES).toEqual([])
    expect(IN_PROCESS_WIDGET_PERMISSION_ID).toBe('window.widget')
  })

  it('defines a permission policy for every host capability', () => {
    for (const capability of Object.keys(PRIVILEGED_PLUGIN_CAPABILITIES) as Array<
      keyof typeof PRIVILEGED_PLUGIN_CAPABILITIES
    >) {
      const policy = HOST_CAPABILITY_PERMISSIONS[capability]
      expect(policy).toBeDefined()
      expect(policy.permissionId).toMatch(/^[a-z]+\.[a-z0-9.-]+$/)
      if (policy.highRisk) {
        expect(policy.minSdkApi).toBe(261130)
      }
    }
  })

  it('allows non-high-risk host capabilities when declared in manifest at supported SDKs', () => {
    expect(
      isHostCapabilityPermitted('browserOpen', { required: ['system.browser-open'] }, 261011)
    ).toBe(true)
    expect(
      isHostCapabilityPermitted('imageTools', { required: ['media.image-tools'] }, 261011)
    ).toBe(true)
    expect(isHostCapabilityPermitted('browserOpen', { required: ['system.shell'] }, 261130)).toBe(
      false
    )
  })

  it('gates high-risk host capabilities on both manifest permission and sdkapi >= 261130', () => {
    expect(isHostCapabilityPermitted('hosts', { required: ['system.hosts'] }, 261011)).toBe(false)
    expect(isHostCapabilityPermitted('hosts', { required: ['system.hosts'] }, 261130)).toBe(true)
    expect(isHostCapabilityPermitted('hosts', { required: ['fs.read'] }, 261130)).toBe(false)

    expect(
      isHostCapabilityPermitted(
        'systemActionsAdvanced',
        { required: ['system.actions.advanced'] },
        261011
      )
    ).toBe(false)
    expect(
      isHostCapabilityPermitted(
        'systemActionsAdvanced',
        { required: ['system.actions.advanced'] },
        261130
      )
    ).toBe(true)
  })

  it('retains legacy diagnostic metadata helpers', () => {
    expect(isPrivilegedPluginFor('browserOpen', 'touch-browser-open')).toBe(true)
    expect(isPrivilegedPluginFor('browserOpen', 'touch-window-manager')).toBe(false)
    expect(isPrivilegedPluginFor('snipasteProcess', undefined)).toBe(false)
    expect(privilegedPluginFor('batchRenameFilesystem')).toBe('touch-batch-rename')
    expect(privilegedPluginFor('snipasteProcess')).toBe('touch-snipaste')
    expect(() =>
      privilegedPluginFor('nope' as keyof typeof PRIVILEGED_PLUGIN_CAPABILITIES)
    ).toThrow()
    expect(SYSTEM_ACTION_PLUGIN_NAMES).toContain('touch-quick-actions')
    expect(SYSTEM_ACTION_PLUGIN_NAMES).toContain('touch-system-actions')
  })
})
