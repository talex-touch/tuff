/// <reference types="node" />

export declare const TUFF_HELPER_DISABLE_ENV: 'TUFF_DISABLE_HELPER'
export declare const TUFF_HELPER_PATH_ENV: 'TUFF_HELPER_PATH'

export interface TuffHelperLocateOptions {
  binaryPath?: string
  resourcesPath?: string
  baseDir?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

export interface TuffHelperStatus {
  available: boolean
  binaryPath: string
  reason?: string
}

export interface TuffHelperSpawnArgsOptions {
  socketPath: string
  dataDir: string
  parentPid?: number
  watchdogMs?: number
  watchStdin?: boolean
  maxFrameBytes?: number
}

export declare function getTuffHelperBinaryName(platform?: NodeJS.Platform): string
export declare function getTuffHelperCandidatePaths(options?: TuffHelperLocateOptions): string[]
export declare function getTuffHelperStatus(options?: TuffHelperLocateOptions): TuffHelperStatus
export declare function resolveTuffHelperBinaryPath(options?: TuffHelperLocateOptions): string
export declare function buildTuffHelperSpawnArgs(options: TuffHelperSpawnArgsOptions): string[]
export declare function buildTuffHelperSpawnEnv(
  baseEnv?: NodeJS.ProcessEnv,
): Record<string, string>
