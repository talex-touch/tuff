import { describe, expect, it } from 'vitest'
import {
  isPluginAlreadyInstalledMessage,
  resolvePluginApplyInstallErrorMessage
} from './plugin-apply-install-utils'

function translate(key: string, params?: unknown): string {
  return `${key}:${JSON.stringify(params ?? null)}`
}

describe('plugin-apply-install-utils', () => {
  it('detects update prompt responses', () => {
    expect(isPluginAlreadyInstalledMessage('plugin already exists')).toBe(true)
    expect(isPluginAlreadyInstalledMessage('10091')).toBe(false)
  })

  it('maps historical install result codes to translated copy', () => {
    expect(resolvePluginApplyInstallErrorMessage('10091', translate)).toBe(
      'plugin.dropInstall.corrupted:null'
    )
    expect(resolvePluginApplyInstallErrorMessage('10092', translate)).toBe(
      'plugin.dropInstall.invalidPackage:null'
    )
    expect(resolvePluginApplyInstallErrorMessage('INTERNAL_ERROR', translate)).toBe(
      'plugin.dropInstall.invalidPackage:null'
    )
  })

  it('collapses unknown responses to a generic install failure', () => {
    expect(resolvePluginApplyInstallErrorMessage('invalid plugin name', translate)).toBe(
      'plugin.dropInstall.installFailed:null'
    )
    expect(resolvePluginApplyInstallErrorMessage(null, translate)).toBe(
      'plugin.dropInstall.installFailed:null'
    )
  })

  it('maps third-party .tpex security scan, integrity, policy, sdkapi, and rollback codes', () => {
    expect(
      resolvePluginApplyInstallErrorMessage(
        'PLUGIN_SCAN_BLOCKED: PLUGIN_SCAN_DYNAMIC_EXECUTION at index.js',
        translate
      )
    ).toBe('plugin.dropInstall.securityScanBlocked:null')
    expect(
      resolvePluginApplyInstallErrorMessage(
        'PLUGIN_SCAN_BLOCKED: PLUGIN_SCAN_FILE_LIMIT_EXCEEDED at assets/editor.main.js',
        translate
      )
    ).toBe('plugin.dropInstall.securityScanFileLimitExceeded:null')
    expect(
      resolvePluginApplyInstallErrorMessage(
        'PLUGIN_SCAN_BLOCKED: PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED at assets/vendor.js',
        translate
      )
    ).toBe('plugin.dropInstall.securityScanTotalLimitExceeded:null')
    expect(
      resolvePluginApplyInstallErrorMessage(
        'PLUGIN_SCAN_UNAVAILABLE: PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED',
        translate
      )
    ).toBe('plugin.dropInstall.securityScanTotalLimitExceeded:null')
    expect(
      resolvePluginApplyInstallErrorMessage('PLUGIN_SCAN_UNAVAILABLE: fail-closed', translate)
    ).toBe('plugin.dropInstall.securityScanUnavailable:null')
    expect(
      resolvePluginApplyInstallErrorMessage('PLUGIN_PACKAGE_INTEGRITY_INVALID: bad hash', translate)
    ).toBe('plugin.dropInstall.integrityFailed:null')
    expect(
      resolvePluginApplyInstallErrorMessage(
        'PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN: node_modules',
        translate
      )
    ).toBe('plugin.dropInstall.nodeModulesForbidden:null')
    expect(
      resolvePluginApplyInstallErrorMessage('PLUGIN_PACKAGE_ENTRY_TYPE_DENIED: symlink', translate)
    ).toBe('plugin.dropInstall.policyRejected:null')
    expect(resolvePluginApplyInstallErrorMessage('SDKAPI_BLOCKED: below floor', translate)).toBe(
      'plugin.dropInstall.sdkapiBlocked:null'
    )
    expect(
      resolvePluginApplyInstallErrorMessage(
        'PLUGIN_UPDATE_LOAD_FAILED: status LOAD_FAILED',
        translate
      )
    ).toBe('plugin.dropInstall.updateRolledBack:null')
  })
})
