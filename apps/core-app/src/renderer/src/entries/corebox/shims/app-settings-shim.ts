export type CoreBoxQuickSelectAction = 'execute' | 'locate'
export const DEFAULT_CORE_BOX_QUICK_SELECT_ACTION: CoreBoxQuickSelectAction = 'execute'

export function normalizeCoreBoxQuickSelectAction(value: unknown): CoreBoxQuickSelectAction {
  return value === 'execute' || value === 'locate' ? value : DEFAULT_CORE_BOX_QUICK_SELECT_ACTION
}

/**
 * Minimal subset of `appSettingOriginData` needed by CoreBox slim entry consumers
 * (e.g. `src/shared/beta-features.ts`). Kept dependency-free; parity with
 * `@talex-touch/utils/common/storage/entity/app-settings` is locked by `app-settings-shim.test.ts`.
 */
export const appSettingOriginData = /*#__PURE__*/ Object.freeze({
  betaFeatures: /*#__PURE__*/ Object.freeze({
    screenshot: false,
    voiceDictation: false,
    voiceQuickEdit: false,
    omniPanel: false,
    browserWorkspace: true,
    herdrRuntime: true,
    secretVault: false,
    sessionOrchestration: false,
    coreBoxWidgets: false
  })
})
