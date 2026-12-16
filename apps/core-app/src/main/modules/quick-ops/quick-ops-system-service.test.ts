import { beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileMock, readdirMock, readFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  readdirMock: vi.fn(),
  readFileMock: vi.fn()
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: execFileMock
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readdir: readdirMock,
    readFile: readFileMock
  }
})

vi.mock('./quick-ops-session-manager', () => ({
  formatDuration: (ms: number) => `${ms}ms`
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.4.17',
    getPath: (name: string) => `/tmp/tuff-${name}`
  }
}))

vi.mock('../../utils/i18n-helper', () => ({
  t: (key: string) => key
}))

import {
  createBatteryStatusInfo,
  QUICK_OPS_BATTERY_READ_FAILED_REASON_CODE,
  QUICK_OPS_BATTERY_UNSUPPORTED_REASON_CODE,
  readBatteryStatusResult,
  resolveBatteryStatusProbe
} from './quick-ops-system-service'

function mockExecFileStdout(stdout: string): void {
  execFileMock.mockImplementation(
    (
      _command: string,
      _args: string[],
      _options: unknown,
      callback: (err: Error | null, res: { stdout: string; stderr: string }) => void
    ) => {
      callback(null, { stdout, stderr: '' })
    }
  )
}

function mockExecFileError(error: Error): void {
  execFileMock.mockImplementation(
    (
      _command: string,
      _args: string[],
      _options: unknown,
      callback: (err: Error | null) => void
    ) => {
      callback(error)
    }
  )
}

describe('quick-ops-system-service battery OS adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('resolves platform-specific battery strategies for darwin, win32, and linux', () => {
    const mac = resolveBatteryStatusProbe('darwin')
    expect(mac.status).toBe('supported')
    if (mac.status === 'supported') {
      expect(mac.value.strategy).toBe('macos-pmset')
    }

    const win = resolveBatteryStatusProbe('win32')
    expect(win.status).toBe('supported')
    if (win.status === 'supported') {
      expect(win.value.strategy).toBe('windows-cim')
    }

    const linux = resolveBatteryStatusProbe('linux')
    expect(linux.status).toBe('supported')
    if (linux.status === 'supported') {
      expect(linux.value.strategy).toBe('linux-sysfs')
    }
  })

  it('fails closed on unsupported platforms without executing probes', async () => {
    const probe = resolveBatteryStatusProbe('freebsd')
    expect(probe).toEqual({
      status: 'unsupported',
      platform: 'freebsd',
      reasonCode: QUICK_OPS_BATTERY_UNSUPPORTED_REASON_CODE,
      recovery: 'Battery status inspection is only supported on macOS, Windows, and Linux.'
    })

    const adapterResult = await readBatteryStatusResult({ platform: 'aix' })
    expect(adapterResult).toEqual({
      status: 'unsupported',
      platform: 'aix',
      reasonCode: QUICK_OPS_BATTERY_UNSUPPORTED_REASON_CODE,
      recovery: 'Battery status inspection is only supported on macOS, Windows, and Linux.'
    })

    const info = await createBatteryStatusInfo({ platform: 'sunos' })
    expect(info).toEqual({
      degradedReason: 'battery-status-unsupported-platform',
      message: 'quickOps.errors.batteryUnsupported'
    })
    expect(execFileMock).not.toHaveBeenCalled()
    expect(readdirMock).not.toHaveBeenCalled()
  })

  it('reads battery status on darwin, win32, and linux and degrades on probe failure', async () => {
    mockExecFileStdout(
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t78%; discharging; 3:12 remaining"
    )
    const macResult = await readBatteryStatusResult({ platform: 'darwin' })
    expect(macResult).toEqual({
      status: 'supported',
      platform: 'darwin',
      value: {
        levelPercent: 78,
        charging: false,
        status: 'discharging',
        source: 'macos-pmset'
      }
    })
    expect(execFileMock).toHaveBeenCalledWith(
      'pmset',
      ['-g', 'batt'],
      { timeout: 3000 },
      expect.any(Function)
    )

    mockExecFileStdout('{"EstimatedChargeRemaining":92,"BatteryStatus":6}')
    const winInfo = await createBatteryStatusInfo({ platform: 'win32' })
    expect(winInfo).toEqual({
      levelPercent: 92,
      charging: true,
      status: 'Charging',
      source: 'windows-cim'
    })

    readdirMock.mockResolvedValueOnce(['BAT0'])
    readFileMock.mockImplementation(async (targetPath: string) => {
      if (targetPath.endsWith('/type')) return 'Battery\n'
      if (targetPath.endsWith('/capacity')) return '45\n'
      if (targetPath.endsWith('/status')) return 'Discharging\n'
      return ''
    })
    const linuxResult = await readBatteryStatusResult({ platform: 'linux' })
    expect(linuxResult).toEqual({
      status: 'supported',
      platform: 'linux',
      value: {
        levelPercent: 45,
        charging: false,
        status: 'Discharging',
        source: 'linux-sysfs'
      }
    })

    mockExecFileError(new Error('pmset unavailable'))
    const degraded = await readBatteryStatusResult({ platform: 'darwin' })
    expect(degraded).toEqual({
      status: 'degraded',
      platform: 'darwin',
      reasonCode: QUICK_OPS_BATTERY_READ_FAILED_REASON_CODE,
      recovery: 'quickOps.errors.batteryReadFailed'
    })

    mockExecFileError(new Error('powershell blocked'))
    await expect(createBatteryStatusInfo({ platform: 'win32' })).resolves.toEqual({
      degradedReason: 'battery-status-read-failed',
      message: 'quickOps.errors.batteryReadFailed'
    })
  })
})
