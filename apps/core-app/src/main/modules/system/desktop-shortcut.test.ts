import { beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileMock, ensureXdotoolAvailableMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  ensureXdotoolAvailableMock: vi.fn(async () => undefined)
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: execFileMock
  }
})

vi.mock('./linux-desktop-tools', () => ({
  ensureXdotoolAvailable: ensureXdotoolAvailableMock
}))

import {
  DESKTOP_SHORTCUT_EXECUTION_FAILED_REASON_CODE,
  DESKTOP_SHORTCUT_UNSUPPORTED_REASON_CODE,
  DESKTOP_SHORTCUT_XDTOOL_UNAVAILABLE_REASON_CODE,
  resolvePlatformShortcutCommand,
  sendPlatformShortcut,
  sendPlatformShortcutResult
} from './desktop-shortcut'

function mockExecFileSuccess(stdout = '', stderr = ''): void {
  execFileMock.mockImplementation(
    (
      _command: string,
      _args: string[],
      callback: (err: Error | null, res: { stdout: string; stderr: string }) => void
    ) => {
      callback(null, { stdout, stderr })
    }
  )
}

function mockExecFileFailure(error: Error): void {
  execFileMock.mockImplementation(
    (_command: string, _args: string[], callback: (err: Error | null) => void) => {
      callback(error)
    }
  )
}

describe('desktop-shortcut OS adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ensureXdotoolAvailableMock.mockResolvedValue(undefined)
    mockExecFileSuccess()
  })

  it('resolves deterministic platform commands for darwin, win32, and linux via platform override', () => {
    const mac = resolvePlatformShortcutCommand('paste', 'darwin')
    expect(mac).toEqual({
      status: 'supported',
      platform: 'darwin',
      value: {
        command: 'osascript',
        args: ['-e', 'tell application "System Events" to keystroke "v" using {command down}']
      }
    })

    const win = resolvePlatformShortcutCommand('copy', 'win32')
    expect(win).toEqual({
      status: 'supported',
      platform: 'win32',
      value: {
        command: 'powershell',
        args: [
          '-NoProfile',
          '-NoLogo',
          '-NonInteractive',
          '-Command',
          "$wshell = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 30; $wshell.SendKeys('^c')"
        ]
      }
    })

    const linux = resolvePlatformShortcutCommand('paste', 'linux')
    expect(linux).toEqual({
      status: 'supported',
      platform: 'linux',
      value: {
        command: 'xdotool',
        args: ['key', '--clearmodifiers', 'ctrl+v'],
        requiresXdotool: true
      }
    })
  })

  it('fails closed on unsupported platforms without executing any command', async () => {
    const resolved = resolvePlatformShortcutCommand('copy', 'freebsd')
    expect(resolved).toEqual({
      status: 'unsupported',
      platform: 'freebsd',
      reasonCode: DESKTOP_SHORTCUT_UNSUPPORTED_REASON_CODE,
      recovery: 'Desktop shortcut automation is only supported on macOS, Windows, and Linux.'
    })

    const result = await sendPlatformShortcutResult('paste', { platform: 'sunos' })
    expect(result).toEqual({
      status: 'unsupported',
      platform: 'sunos',
      reasonCode: DESKTOP_SHORTCUT_UNSUPPORTED_REASON_CODE,
      recovery: 'Desktop shortcut automation is only supported on macOS, Windows, and Linux.'
    })
    expect(execFileMock).not.toHaveBeenCalled()
    expect(ensureXdotoolAvailableMock).not.toHaveBeenCalled()

    await expect(sendPlatformShortcut('copy', { platform: 'aix' })).rejects.toMatchObject({
      message: 'Unsupported platform: aix',
      code: DESKTOP_SHORTCUT_UNSUPPORTED_REASON_CODE
    })
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('executes darwin, win32, and linux shortcut commands and reports degraded outcomes cleanly', async () => {
    await sendPlatformShortcut('copy', { platform: 'darwin' })
    expect(execFileMock).toHaveBeenCalledWith(
      'osascript',
      ['-e', 'tell application "System Events" to keystroke "c" using {command down}'],
      expect.any(Function)
    )

    execFileMock.mockClear()
    await sendPlatformShortcut('paste', { platform: 'win32' })
    expect(execFileMock).toHaveBeenCalledWith(
      'powershell',
      expect.arrayContaining(['-NoProfile', '-NoLogo', '-NonInteractive', '-Command']),
      expect.any(Function)
    )

    execFileMock.mockClear()
    const linuxOk = await sendPlatformShortcutResult('copy', { platform: 'linux' })
    expect(linuxOk.status).toBe('supported')
    expect(ensureXdotoolAvailableMock).toHaveBeenCalledTimes(1)
    expect(execFileMock).toHaveBeenCalledWith(
      'xdotool',
      ['key', '--clearmodifiers', 'ctrl+c'],
      expect.any(Function)
    )

    execFileMock.mockClear()
    ensureXdotoolAvailableMock.mockRejectedValueOnce(new Error('xdotool missing'))
    const xdotoolDegraded = await sendPlatformShortcutResult('paste', { platform: 'linux' })
    expect(xdotoolDegraded).toEqual({
      status: 'degraded',
      platform: 'linux',
      reasonCode: DESKTOP_SHORTCUT_XDTOOL_UNAVAILABLE_REASON_CODE,
      recovery: 'xdotool missing'
    })
    expect(execFileMock).not.toHaveBeenCalled()

    mockExecFileFailure(new Error('osascript failed'))
    const execDegraded = await sendPlatformShortcutResult('paste', { platform: 'darwin' })
    expect(execDegraded).toEqual({
      status: 'degraded',
      platform: 'darwin',
      reasonCode: DESKTOP_SHORTCUT_EXECUTION_FAILED_REASON_CODE,
      recovery: 'osascript failed'
    })
  })
})
