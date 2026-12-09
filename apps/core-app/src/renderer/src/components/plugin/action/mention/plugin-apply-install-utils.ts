type InstallPromptTranslate = (key: string, params?: Record<string, unknown>) => string

export function isPluginAlreadyInstalledMessage(message: unknown): boolean {
  return message === 'plugin already exists'
}

export function resolvePluginApplyInstallErrorMessage(
  message: unknown,
  t: InstallPromptTranslate
): string {
  const normalized = typeof message === 'string' ? message.trim() : ''

  if (!normalized) {
    return t('plugin.dropInstall.installFailed')
  }

  if (normalized === '10091') {
    return t('plugin.dropInstall.corrupted')
  }

  if (normalized === '10092' || normalized === 'INTERNAL_ERROR') {
    return t('plugin.dropInstall.invalidPackage')
  }

  if (normalized.startsWith('PLUGIN_SCAN_BLOCKED')) {
    if (normalized.includes('PLUGIN_SCAN_FILE_LIMIT_EXCEEDED')) {
      return t('plugin.dropInstall.securityScanFileLimitExceeded')
    }
    if (normalized.includes('PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED')) {
      return t('plugin.dropInstall.securityScanTotalLimitExceeded')
    }
    return t('plugin.dropInstall.securityScanBlocked')
  }

  if (normalized.startsWith('PLUGIN_SCAN_UNAVAILABLE')) {
    if (normalized.includes('PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED')) {
      return t('plugin.dropInstall.securityScanTotalLimitExceeded')
    }
    return t('plugin.dropInstall.securityScanUnavailable')
  }

  if (
    normalized.startsWith('PLUGIN_PACKAGE_INTEGRITY_INVALID') ||
    normalized.startsWith('PLUGIN_PACKAGE_ARTIFACT_DIGEST_MISMATCH')
  ) {
    return t('plugin.dropInstall.integrityFailed')
  }

  if (normalized.startsWith('PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN')) {
    return t('plugin.dropInstall.nodeModulesForbidden')
  }

  if (
    normalized.startsWith('PLUGIN_PACKAGE_ENTRY_') ||
    normalized.startsWith('PLUGIN_PACKAGE_POLICY_')
  ) {
    return t('plugin.dropInstall.policyRejected')
  }

  if (normalized.startsWith('SDKAPI_BLOCKED')) {
    return t('plugin.dropInstall.sdkapiBlocked')
  }

  if (
    normalized.startsWith('PLUGIN_UPDATE_LOAD_FAILED') ||
    normalized.startsWith('PLUGIN_UPDATE_ACTIVATION_FAILED')
  ) {
    return t('plugin.dropInstall.updateRolledBack')
  }

  return t('plugin.dropInstall.installFailed')
}
