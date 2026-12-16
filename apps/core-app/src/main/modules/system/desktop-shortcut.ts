import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { withOSAdapterResult, type OSAdapterResult } from '@talex-touch/utils/electron'
import { ensureXdotoolAvailable } from './linux-desktop-tools'

const execFileAsync = promisify(execFile)

export type DesktopShortcut = 'copy' | 'paste'

export const DESKTOP_SHORTCUT_UNSUPPORTED_REASON_CODE = 'DESKTOP_SHORTCUT_UNSUPPORTED_PLATFORM'
export const DESKTOP_SHORTCUT_XDTOOL_UNAVAILABLE_REASON_CODE = 'DESKTOP_SHORTCUT_XDTOOL_UNAVAILABLE'
export const DESKTOP_SHORTCUT_EXECUTION_FAILED_REASON_CODE = 'DESKTOP_SHORTCUT_EXECUTION_FAILED'

export interface DesktopShortcutCommandSpec {
  command: string
  args: string[]
  requiresXdotool?: boolean
}

export interface SendPlatformShortcutOptions {
  platform?: NodeJS.Platform
}

const MAC_SHORTCUT_KEYS: Record<DesktopShortcut, string> = {
  copy: 'c',
  paste: 'v'
}

const WIN_SHORTCUT_KEYS: Record<DesktopShortcut, string> = {
  copy: 'c',
  paste: 'v'
}

const LINUX_SHORTCUT_KEYS: Record<DesktopShortcut, string> = {
  copy: 'ctrl+c',
  paste: 'ctrl+v'
}

function createWindowsSendKeysScript(shortcut: DesktopShortcut): string {
  return `$wshell = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 30; $wshell.SendKeys('^${WIN_SHORTCUT_KEYS[shortcut]}')`
}

export function resolvePlatformShortcutCommand(
  shortcut: DesktopShortcut,
  platform?: NodeJS.Platform
): OSAdapterResult<DesktopShortcutCommandSpec> {
  return withOSAdapterResult<void, DesktopShortcutCommandSpec>({
    platform,
    darwin: () => ({
      command: 'osascript',
      args: [
        '-e',
        `tell application "System Events" to keystroke "${MAC_SHORTCUT_KEYS[shortcut]}" using {command down}`
      ]
    }),
    win32: () => ({
      command: 'powershell',
      args: [
        // `-NoLogo` only suppresses the banner; it is not `-NoProfile`, so a user's profile script
        // still ran inside this invocation (#350).
        '-NoProfile',
        '-NoLogo',
        '-NonInteractive',
        '-Command',
        createWindowsSendKeysScript(shortcut)
      ]
    }),
    linux: () => ({
      command: 'xdotool',
      args: ['key', '--clearmodifiers', LINUX_SHORTCUT_KEYS[shortcut]],
      requiresXdotool: true
    }),
    unsupportedReasonCode: DESKTOP_SHORTCUT_UNSUPPORTED_REASON_CODE,
    unsupportedRecovery:
      'Desktop shortcut automation is only supported on macOS, Windows, and Linux.'
  })
}

async function executeResolvedShortcutCommand(
  spec: DesktopShortcutCommandSpec,
  onStageChange?: (stage: 'xdotool' | 'exec') => void
): Promise<void> {
  if (spec.requiresXdotool) {
    onStageChange?.('xdotool')
    await ensureXdotoolAvailable()
  }
  onStageChange?.('exec')
  await execFileAsync(spec.command, spec.args)
}

export async function sendPlatformShortcutResult(
  shortcut: DesktopShortcut,
  options?: SendPlatformShortcutOptions
): Promise<OSAdapterResult<DesktopShortcutCommandSpec>> {
  const resolved = resolvePlatformShortcutCommand(shortcut, options?.platform)
  if (resolved.status !== 'supported') {
    return resolved
  }

  let stage: 'xdotool' | 'exec' = resolved.value.requiresXdotool ? 'xdotool' : 'exec'
  try {
    await executeResolvedShortcutCommand(resolved.value, (nextStage) => {
      stage = nextStage
    })
    return resolved
  } catch (error) {
    if (stage === 'xdotool') {
      return {
        status: 'degraded',
        platform: resolved.platform,
        reasonCode: DESKTOP_SHORTCUT_XDTOOL_UNAVAILABLE_REASON_CODE,
        recovery:
          error instanceof Error
            ? error.message
            : 'Install xdotool and ensure it is available in PATH.'
      }
    }
    return {
      status: 'degraded',
      platform: resolved.platform,
      reasonCode: DESKTOP_SHORTCUT_EXECUTION_FAILED_REASON_CODE,
      recovery:
        error instanceof Error ? error.message : 'Failed to execute platform shortcut command.'
    }
  }
}

export async function sendPlatformShortcut(
  shortcut: DesktopShortcut,
  options?: SendPlatformShortcutOptions
): Promise<void> {
  const resolved = resolvePlatformShortcutCommand(shortcut, options?.platform)
  if (resolved.status !== 'supported') {
    throw Object.assign(new Error(`Unsupported platform: ${resolved.platform}`), {
      code: resolved.reasonCode,
      recovery: resolved.recovery
    })
  }

  await executeResolvedShortcutCommand(resolved.value)
}
