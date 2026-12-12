export declare const REQUIRED_SECRET_NAMES: readonly string[]
export declare const PRODUCTION_REQUIRED_SECRET_NAMES: readonly string[]
export declare const FEATURE_GATED_SECRET_NAMES: readonly string[]
export declare const OPTIONAL_SECRET_NAMES: readonly string[]
export declare const DEPLOYMENT_CREDENTIAL_NAMES: readonly string[]
export declare const DEFAULT_WORKER_SCRIPT_NAME: string
export declare const LOCAL_PREVIEW_MARKER_NAME: string

export declare const DEPLOYMENT_SECRET_ERROR_CODES: {
  readonly missingConfiguration: string
  readonly metadataUnavailable: string
  readonly missingInventory: string
  readonly invalidBindingType: string
  readonly localMarkerConfigured: string
}

export declare const DEPLOYMENT_SECRET_EXIT_CODES: {
  readonly missingConfiguration: number
  readonly metadataUnavailable: number
  readonly missingInventory: number
  readonly invalidBindingType: number
  readonly localMarkerConfigured: number
}

export declare class DeploymentSecretPreflightError extends Error {
  code: string
  exitCode: number
  missingNames: string[]
  invalidTypeNames: string[]
  constructor(code: string, message: string, options?: {
    exitCode?: number
    missingNames?: string[]
    invalidTypeNames?: string[]
  })
}

export interface WorkerSecretBinding {
  name: string
  type: string | null
}

export interface WorkerSecretPreflightResult {
  scriptName: string
  required: string[]
  featureGatedPresent: string[]
  featureGatedAbsent: string[]
  optionalPresent: string[]
}

export declare function requiredProductionWorkerSecretNames(): readonly string[]
export declare function parseWorkerSecrets(payload: unknown): WorkerSecretBinding[]
export declare function assertWorkerCredentialBindings(
  bindings: WorkerSecretBinding[],
  scriptName?: string,
): WorkerSecretPreflightResult

export declare function runDeploymentSecretPreflight(options?: {
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  logger?: Pick<Console, 'log' | 'warn' | 'error'>
}): Promise<WorkerSecretPreflightResult>
