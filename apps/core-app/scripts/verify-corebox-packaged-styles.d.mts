export interface CoreBoxPackagedStyleStats {
  entryCssFiles: string[]
  totalCoreboxCssFiles: number
  entryCssBytes: number
  totalCoreboxCssBytes: number
  checkedVueFiles: number
  missingUtilityClasses: number
  missingStaticIcons: number
  iconAtlasCollections: number
}

export interface CoreBoxPackagedStyleVerificationResult {
  ok: boolean
  errors: string[]
  stats: CoreBoxPackagedStyleStats
}

export declare const REQUIRED_COREBOX_ENTRY_CSS_SELECTORS: readonly string[]
export declare const REQUIRED_COREBOX_TUFFEX_COMPONENT_SELECTORS: readonly string[]
export declare const FORBIDDEN_COREBOX_ENTRY_CSS_SELECTORS: readonly string[]
export declare const MAX_COREBOX_ENTRY_CSS_BYTES: number

export declare function verifyPackagedCoreBoxStyles(
  rendererOutDir?: string,
  mainOutDir?: string
): CoreBoxPackagedStyleVerificationResult
