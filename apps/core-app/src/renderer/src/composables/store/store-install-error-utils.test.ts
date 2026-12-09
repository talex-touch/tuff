import { describe, expect, it } from 'vitest'
import { resolveStoreInstallFailureReason } from './store-install-error-utils'

function translate(key: string, params?: unknown): string {
  return `${key}:${JSON.stringify(params ?? null)}`
}

describe('resolveStoreInstallFailureReason', () => {
  it('maps known install codes to translated reasons', () => {
    expect(resolveStoreInstallFailureReason('STORE_INSTALL_NO_SOURCE', translate)).toBe(
      'store.installation.reasons.noSource:null'
    )
    expect(resolveStoreInstallFailureReason('INSTALL_FAILED', translate)).toBe(
      'store.installation.reasons.installFailed:null'
    )
    expect(resolveStoreInstallFailureReason('UNAUTHORIZED', translate)).toBe(
      'store.installation.reasons.authRequired:null'
    )
    expect(resolveStoreInstallFailureReason('HTTP_ERROR_503', translate)).toBe(
      'store.installation.reasons.httpError:{"status":"503"}'
    )
  })

  it('maps aborted download errors to network timeout reason', () => {
    expect(resolveStoreInstallFailureReason('The operation was aborted', translate)).toBe(
      'store.installation.reasons.networkTimeout:null'
    )
    expect(resolveStoreInstallFailureReason('NETWORK_TIMEOUT after 30000ms', translate)).toBe(
      'store.installation.reasons.networkTimeout:null'
    )
  })

  it('maps sdk gate messages to readable reasons', () => {
    expect(resolveStoreInstallFailureReason('SDKAPI_BLOCKED', translate)).toBe(
      'store.installation.reasons.sdkapiBlocked:null'
    )
    expect(
      resolveStoreInstallFailureReason(
        'Plugin "demo" is blocked because manifest.json must declare sdkapi >= 251212.',
        translate
      )
    ).toBe('store.installation.reasons.sdkapiMissing:null')
    expect(
      resolveStoreInstallFailureReason(
        'Plugin "demo" is blocked because sdkapi "abc" is invalid. Use YYMMDD format and declare at least 251212.',
        translate
      )
    ).toBe('store.installation.reasons.sdkapiInvalid:null')
    expect(
      resolveStoreInstallFailureReason(
        'Plugin "demo" is blocked because sdkapi 251211 is below the minimum supported baseline 251212.',
        translate
      )
    ).toBe('store.installation.reasons.sdkapiOutdated:{"declared":"251211","minimum":"251212"}')
    expect(
      resolveStoreInstallFailureReason(
        'Plugin "demo" is blocked by the sdkapi hard-cut gate.',
        translate
      )
    ).toBe('store.installation.reasons.sdkapiBlocked:null')
  })

  it('preserves unknown messages for diagnostics', () => {
    expect(resolveStoreInstallFailureReason('Install queue is not ready', translate)).toBe(
      'Install queue is not ready'
    )
  })

  it('maps third-party .tpex security scan, integrity, policy, and rollback failure codes', () => {
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_SCAN_BLOCKED: PLUGIN_SCAN_RAW_RUNTIME_ESCAPE at index.js',
        translate
      )
    ).toBe('store.installation.reasons.securityScanBlocked:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_SCAN_BLOCKED: PLUGIN_SCAN_FILE_LIMIT_EXCEEDED at assets/editor.main.js',
        translate
      )
    ).toBe('store.installation.reasons.securityScanFileLimitExceeded:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_SCAN_BLOCKED: PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED at assets/vendor.js',
        translate
      )
    ).toBe('store.installation.reasons.securityScanTotalLimitExceeded:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_SCAN_UNAVAILABLE: PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED',
        translate
      )
    ).toBe('store.installation.reasons.securityScanTotalLimitExceeded:null')
    expect(
      resolveStoreInstallFailureReason('PLUGIN_SCAN_UNAVAILABLE: engine failed', translate)
    ).toBe('store.installation.reasons.securityScanUnavailable:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_PACKAGE_INTEGRITY_INVALID: _signature mismatch',
        translate
      )
    ).toBe('store.installation.reasons.packageIntegrityInvalid:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN: node_modules/x/index.js',
        translate
      )
    ).toBe('store.installation.reasons.packageNodeModulesForbidden:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_PACKAGE_ARTIFACT_DIGEST_MISMATCH: changed before extraction',
        translate
      )
    ).toBe('store.installation.reasons.trustPackageMismatch:null')
    expect(
      resolveStoreInstallFailureReason(
        'PLUGIN_UPDATE_ACTIVATION_FAILED: plugin threw during enable',
        translate
      )
    ).toBe('store.installation.reasons.updateRolledBack:null')
  })
})
