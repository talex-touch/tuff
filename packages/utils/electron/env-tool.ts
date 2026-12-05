import type { ExecException } from 'node:child_process'
import process from 'node:process'
import { execFileSafe } from '../common/utils/safe-shell'

type ExecError = { error?: unknown }

export interface IGlobalPkgResult {
  exist: boolean
  error?: ExecException
  name?: string
  version?: string
}

export async function checkGlobalPackageExist(packageName: string): Promise<IGlobalPkgResult> {
  const name = packageName.trim()
  if (!name) {
    throw new Error('Package name is required')
  }

  try {
    const { stdout, stderr } = await execFileSafe('npm', ['list', '-g', name])
    if (stderr) {
      const stderrError = Object.assign(new Error('Failed to check global package'), {
        error: stderr
      })
      throw stderrError
    }

    const lines = stdout.split('\n')
    const lastLine = lines[lines.length - 3]
    const match = lastLine.match(/([^@\s]+)@(\S+)/)
    if (match) {
      return {
        exist: true,
        name: match[1],
        version: match[2]
      } as IGlobalPkgResult
    }

    return {
      exist: false
    } as IGlobalPkgResult
  } catch (error) {
    const execError = Object.assign(new Error('Failed to check global package'), {
      error: error as ExecError
    })
    return Promise.reject(execError)
  }
}

// Check npm version
export function getNpmVersion(): Promise<string | null> {
  return execFileSafe('npm', ['--version'])
    .then(({ stdout, stderr }) => {
      if (stderr) {
        return null
      }
      return stdout.trim()
    })
    .catch(() => null)
}

export interface OSAdapter<R, T> {
  win32?: (payload: R) => T
  darwin?: (payload: R) => T
  linux?: (payload: R) => T
  /**
   * Executed before platform-specific functions.
   * Its return value will be passed as a parameter to the platform-specific function.
   */
  onBeforeExecute?: () => R
}

export type OSAdapterStatus = 'supported' | 'degraded' | 'unsupported'

export const OS_ADAPTER_UNSUPPORTED_REASON_CODE = 'OS_ADAPTER_UNSUPPORTED_PLATFORM'

export interface OSAdapterSupportedResult<T> {
  status: 'supported'
  platform: NodeJS.Platform
  value: T
}

export interface OSAdapterDegradedResult<T> {
  status: 'degraded'
  platform: NodeJS.Platform
  value?: T
  reasonCode: string
  recovery?: string
}

export interface OSAdapterUnsupportedResult {
  status: 'unsupported'
  platform: NodeJS.Platform
  value?: undefined
  reasonCode: string
  recovery?: string
}

export type OSAdapterResult<T> =
  | OSAdapterSupportedResult<T>
  | OSAdapterDegradedResult<T>
  | OSAdapterUnsupportedResult

const OS_ADAPTER_OUTCOME_SYMBOL = Symbol.for('@talex-touch/utils/os-adapter-outcome')

export interface OSAdapterDegradedOutcome<T> {
  readonly [OS_ADAPTER_OUTCOME_SYMBOL]?: true
  readonly status: 'degraded'
  readonly value?: T
  readonly reasonCode: string
  readonly recovery?: string
}

export interface OSAdapterUnsupportedOutcome {
  readonly [OS_ADAPTER_OUTCOME_SYMBOL]?: true
  readonly status: 'unsupported'
  readonly reasonCode: string
  readonly recovery?: string
}

export type OSAdapterHandlerResult<T> =
  | T
  | OSAdapterDegradedOutcome<T>
  | OSAdapterUnsupportedOutcome

export interface OSAdapterResultOptions<R, T> {
  win32?: (payload: R) => OSAdapterHandlerResult<T>
  darwin?: (payload: R) => OSAdapterHandlerResult<T>
  linux?: (payload: R) => OSAdapterHandlerResult<T>
  onBeforeExecute?: () => R
  /** Optional platform override for deterministic unit tests without mutating process.platform. */
  platform?: NodeJS.Platform
  /** Stable reasonCode returned when no handler exists for the resolved platform. */
  unsupportedReasonCode?: string
  /** Optional recovery guidance returned when no handler exists for the resolved platform. */
  unsupportedRecovery?: string
}

export function osAdapterDegraded<T = never>(
  reasonCode: string,
  options?: { value?: T; recovery?: string }
): OSAdapterDegradedOutcome<T> {
  return {
    [OS_ADAPTER_OUTCOME_SYMBOL]: true,
    status: 'degraded',
    reasonCode,
    ...(options && options.value !== undefined ? { value: options.value } : {}),
    ...(options?.recovery !== undefined ? { recovery: options.recovery } : {})
  }
}

export function osAdapterUnsupported(
  reasonCode: string,
  recovery?: string
): OSAdapterUnsupportedOutcome {
  return {
    [OS_ADAPTER_OUTCOME_SYMBOL]: true,
    status: 'unsupported',
    reasonCode,
    ...(recovery !== undefined ? { recovery } : {})
  }
}

function resolveOSAdapterHandler<R, T>(
  options: OSAdapterResultOptions<R, T>,
  platform: NodeJS.Platform
): ((payload: R) => OSAdapterHandlerResult<T>) | undefined {
  switch (platform) {
    case 'win32':
      return options.win32
    case 'darwin':
      return options.darwin
    case 'linux':
      return options.linux
    default:
      return undefined
  }
}

function isOSAdapterOutcome<T>(
  value: OSAdapterHandlerResult<T>
): value is OSAdapterDegradedOutcome<T> | OSAdapterUnsupportedOutcome {
  if (typeof value !== 'object' || value === null) return false
  if (OS_ADAPTER_OUTCOME_SYMBOL in value) return true
  const candidate = value as { status?: unknown; reasonCode?: unknown }
  return (
    (candidate.status === 'degraded' || candidate.status === 'unsupported') &&
    typeof candidate.reasonCode === 'string' &&
    candidate.reasonCode.length > 0
  )
}

/**
 * Typed OS adapter that executes platform-specific logic and returns a discriminated
 * supported/degraded/unsupported result with stable reasonCode metadata.
 */
export function withOSAdapterResult<R = void, T = unknown>(
  options: OSAdapterResultOptions<R, T>
): OSAdapterResult<T> {
  const targetPlatform = options.platform ?? process.platform
  const payload = options.onBeforeExecute?.() as R
  const handler = resolveOSAdapterHandler(options, targetPlatform)

  if (!handler) {
    return {
      status: 'unsupported',
      platform: targetPlatform,
      reasonCode: options.unsupportedReasonCode ?? OS_ADAPTER_UNSUPPORTED_REASON_CODE,
      ...(options.unsupportedRecovery !== undefined
        ? { recovery: options.unsupportedRecovery }
        : {})
    }
  }

  const outcome = handler(payload)
  if (isOSAdapterOutcome(outcome)) {
    if (outcome.status === 'degraded') {
      return {
        status: 'degraded',
        platform: targetPlatform,
        reasonCode: outcome.reasonCode,
        ...(outcome.value !== undefined ? { value: outcome.value } : {}),
        ...(outcome.recovery !== undefined ? { recovery: outcome.recovery } : {})
      }
    }
    return {
      status: 'unsupported',
      platform: targetPlatform,
      reasonCode: outcome.reasonCode,
      ...(outcome.recovery !== undefined ? { recovery: outcome.recovery } : {})
    }
  }

  return {
    status: 'supported',
    platform: targetPlatform,
    value: outcome
  }
}

/**
 * An adapter function that executes different logic depending on the operating system platform.
 * @param options An object containing implementations for different platforms.
 * @returns The execution result of the platform-specific function.
 */
export function withOSAdapter<R, T>(options: OSAdapter<R, T>): T | undefined {
  const payload = options.onBeforeExecute?.()

  const arg = payload as R

  switch (process.platform) {
    case 'win32':
      return options.win32?.(arg)
    case 'darwin':
      return options.darwin?.(arg)
    case 'linux':
      return options.linux?.(arg)
    default:
      return undefined
  }
}
