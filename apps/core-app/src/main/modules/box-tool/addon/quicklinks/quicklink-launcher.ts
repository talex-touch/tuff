import { execFile } from 'node:child_process'
import type { QuicklinkOpenResult } from './quicklink-types'
import { validateQuicklinkResolvedUrl } from './quicklink-template'

const MAX_TARGET_APP_LENGTH = 128
const DEFAULT_LAUNCH_TIMEOUT_MS = 5_000

/**
 * Strict allowlist pattern for target app names, macOS bundle IDs, or executable names:
 * rejects leading `-`, path traversal `..`, quotes, pipes, semicolons, backticks, `$`, newlines.
 */
const SAFE_TARGET_APP_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9 ._+@()-]{0,127}$/
const SAFE_LINUX_EXEC_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SAFE_WINDOWS_EXE_PATH_PATTERN = /^[a-zA-Z]:\\[a-zA-Z0-9 ._\\()-]{1,220}\.exe$/i

export type QuicklinkExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; shell: false }
) => Promise<void>

export interface QuicklinkLauncherOptions {
  platform?: NodeJS.Platform
  execFileFn?: QuicklinkExecFileFn
  openExternalFn?: (url: string) => Promise<void>
  timeoutMs?: number
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; shell: false }
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], options, (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

export function validateTargetAppName(
  rawTargetApp: string | null | undefined,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (typeof rawTargetApp !== 'string') return null
  const trimmed = rawTargetApp.trim()
  if (!trimmed || trimmed.length > MAX_TARGET_APP_LENGTH) return null
  if (trimmed.includes('..') || /[\0\r\n\t`$|;&<>]/.test(trimmed)) return null
  if (trimmed.startsWith('-')) return null

  if (platform === 'darwin') {
    return SAFE_TARGET_APP_NAME_PATTERN.test(trimmed) ? trimmed : null
  }
  if (platform === 'win32') {
    return SAFE_WINDOWS_EXE_PATH_PATTERN.test(trimmed) ? trimmed : null
  }
  return SAFE_LINUX_EXEC_PATTERN.test(trimmed) ? trimmed : null
}

/**
 * Opens a validated quicklink URL with optional target application strictly via `execFile`
 * (`shell: false`, never shell interpolation) with bounded timeouts.
 */
export async function launchQuicklinkUrl(
  rawUrl: string,
  targetApp?: string | null,
  options: QuicklinkLauncherOptions = {}
): Promise<QuicklinkOpenResult> {
  const url = validateQuicklinkResolvedUrl(rawUrl)
  if (!url) {
    return {
      status: 'blocked',
      reason: 'invalid-quicklink-url'
    }
  }

  const platform = options.platform ?? process.platform
  const execFileFn = options.execFileFn ?? defaultExecFile
  const timeoutMs = options.timeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS
  const execOptions = {
    timeout: timeoutMs,
    windowsHide: true,
    shell: false as const
  }

  const requestedApp = typeof targetApp === 'string' ? targetApp.trim() : ''
  if (requestedApp) {
    const validatedApp = validateTargetAppName(requestedApp, platform)
    if (!validatedApp) {
      return {
        status: 'blocked',
        url,
        reason: 'invalid-target-app'
      }
    }

    try {
      if (platform === 'darwin') {
        await execFileFn('/usr/bin/open', ['-a', validatedApp, '--', url], execOptions)
      } else if (platform === 'win32') {
        await execFileFn(validatedApp, [url], execOptions)
      } else {
        await execFileFn(validatedApp, [url], execOptions)
      }
      return {
        status: 'completed',
        url,
        targetApp: validatedApp
      }
    } catch {
      return {
        status: 'failed',
        url,
        targetApp: validatedApp,
        reason: 'target-app-launch-failed'
      }
    }
  }

  try {
    if (options.openExternalFn) {
      await options.openExternalFn(url)
    } else if (platform === 'darwin') {
      await execFileFn('/usr/bin/open', ['--', url], execOptions)
    } else if (platform === 'linux') {
      await execFileFn('xdg-open', [url], execOptions)
    } else {
      return {
        status: 'blocked',
        url,
        reason: 'default-launcher-unavailable'
      }
    }
    return {
      status: 'completed',
      url
    }
  } catch {
    return {
      status: 'failed',
      url,
      reason: 'open-url-failed'
    }
  }
}
