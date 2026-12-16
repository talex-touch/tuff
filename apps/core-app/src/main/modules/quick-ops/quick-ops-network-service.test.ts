import { beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn()
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFile: execFileMock
  }
})

vi.mock('../../utils/i18n-helper', () => ({
  t: (key: string) => key
}))

import {
  createSystemProxyInfo,
  getPortProcessInfo,
  getPortProcessInfoResult,
  QUICK_OPS_PORT_PROCESS_INVALID_PORT_REASON_CODE,
  QUICK_OPS_PORT_PROCESS_PROBE_FAILED_REASON_CODE,
  QUICK_OPS_PORT_PROCESS_UNSUPPORTED_REASON_CODE,
  QUICK_OPS_SYSTEM_PROXY_PROBE_FAILED_REASON_CODE,
  QUICK_OPS_SYSTEM_PROXY_UNSUPPORTED_REASON_CODE,
  readSystemProxyResult,
  resolvePortProcessProbe,
  resolveSystemProxyProbe
} from './quick-ops-network-service'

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

describe('quick-ops-network-service OS adapters', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('resolves system proxy probe strategies across darwin, win32, linux, and fails closed on unknown platforms', async () => {
    const mac = resolveSystemProxyProbe('darwin')
    expect(mac.status).toBe('supported')
    if (mac.status === 'supported') expect(mac.value.strategy).toBe('macos-scutil')

    const win = resolveSystemProxyProbe('win32')
    expect(win.status).toBe('supported')
    if (win.status === 'supported') expect(win.value.strategy).toBe('windows-registry')

    const linux = resolveSystemProxyProbe('linux')
    expect(linux.status).toBe('supported')
    if (linux.status === 'supported') expect(linux.value.strategy).toBe('linux-gsettings')

    const unsupported = resolveSystemProxyProbe('freebsd')
    expect(unsupported).toEqual({
      status: 'unsupported',
      platform: 'freebsd',
      reasonCode: QUICK_OPS_SYSTEM_PROXY_UNSUPPORTED_REASON_CODE,
      recovery:
        'System proxy inspection is only supported on macOS, Windows, and Linux; environment proxy variables remain readable.'
    })

    const proxyInfo = await createSystemProxyInfo({
      platform: 'freebsd',
      env: { HTTPS_PROXY: 'https://proxy.local:8443' }
    })
    expect(proxyInfo).toEqual({
      platform: 'freebsd',
      status: 'degraded',
      environment: [{ source: 'HTTPS_PROXY', value: 'https://proxy.local:8443/' }],
      system: [],
      degradedReason: 'system-proxy-unsupported-platform',
      degradedMessage:
        'System proxy inspection is only supported on macOS, Windows, and Linux; environment proxy variables remain readable.'
    })
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('executes system proxy probes on darwin, win32, and linux and reports degraded failures', async () => {
    mockExecFileStdout('HTTPEnable : 1\nHTTPProxy : proxy.local\nHTTPPort : 8080')
    await expect(readSystemProxyResult({ platform: 'darwin' })).resolves.toEqual({
      status: 'supported',
      platform: 'darwin',
      value: [{ source: 'macos-system', name: 'HTTP', value: 'proxy.local:8080' }]
    })

    mockExecFileStdout('{"ProxyEnable":1,"ProxyServer":"proxy.win:8080"}')
    await expect(createSystemProxyInfo({ platform: 'win32', env: {} })).resolves.toMatchObject({
      platform: 'win32',
      status: 'detected',
      system: [{ source: 'windows-system', name: 'ProxyServer', value: 'proxy.win:8080' }]
    })

    mockExecFileStdout("'manual'\n")
    await expect(readSystemProxyResult({ platform: 'linux' })).resolves.toEqual({
      status: 'supported',
      platform: 'linux',
      value: [{ source: 'linux-gsettings', name: 'GNOME Proxy Mode', value: 'manual' }]
    })

    mockExecFileError(new Error('gsettings unavailable'))
    await expect(readSystemProxyResult({ platform: 'linux' })).resolves.toEqual({
      status: 'degraded',
      platform: 'linux',
      reasonCode: QUICK_OPS_SYSTEM_PROXY_PROBE_FAILED_REASON_CODE,
      recovery: 'gsettings unavailable'
    })
  })

  it('resolves and executes port process probes across darwin, win32, linux, invalid ports, and unsupported platforms', async () => {
    const winPlan = resolvePortProcessProbe(5173, 'win32')
    expect(winPlan.status).toBe('supported')
    if (winPlan.status === 'supported') {
      expect(winPlan.value.strategy).toBe('windows-nettcpconnection')
      expect(winPlan.value.command).toBe('powershell.exe')
      expect(winPlan.value.windowsHide).toBe(true)
    }

    const macPlan = resolvePortProcessProbe(5173, 'darwin')
    expect(macPlan.status).toBe('supported')
    if (macPlan.status === 'supported') {
      expect(macPlan.value.strategy).toBe('lsof')
      expect(macPlan.value.command).toBe('lsof')
    }

    const linuxPlan = resolvePortProcessProbe(5173, 'linux')
    expect(linuxPlan.status).toBe('supported')
    if (linuxPlan.status === 'supported') {
      expect(linuxPlan.value.strategy).toBe('lsof')
    }

    expect(resolvePortProcessProbe(0, 'darwin')).toEqual({
      status: 'degraded',
      platform: 'darwin',
      reasonCode: QUICK_OPS_PORT_PROCESS_INVALID_PORT_REASON_CODE,
      recovery: 'Provide an integer TCP port between 1 and 65535.'
    })

    expect(resolvePortProcessProbe(5173, 'openbsd')).toEqual({
      status: 'unsupported',
      platform: 'openbsd',
      reasonCode: QUICK_OPS_PORT_PROCESS_UNSUPPORTED_REASON_CODE,
      recovery: 'Local TCP port owner inspection is only supported on macOS, Windows, and Linux.'
    })

    await expect(getPortProcessInfo(5173, { platform: 'openbsd' })).resolves.toBeNull()
    await expect(getPortProcessInfo(99999, { platform: 'linux' })).resolves.toBeNull()
    expect(execFileMock).not.toHaveBeenCalled()

    mockExecFileStdout('p4321\ncnode\n')
    await expect(getPortProcessInfoResult(5173, { platform: 'linux' })).resolves.toEqual({
      status: 'supported',
      platform: 'linux',
      value: { pid: 4321, name: 'node', command: 'node', source: 'lsof' }
    })

    mockExecFileStdout('{"Pid":8888,"Name":"node","Path":"C:\\\\node.exe"}')
    await expect(getPortProcessInfo(5173, { platform: 'win32' })).resolves.toEqual({
      pid: 8888,
      name: 'node',
      command: 'C:\\node.exe',
      source: 'windows-nettcpconnection'
    })

    mockExecFileError(new Error('lsof denied'))
    await expect(getPortProcessInfoResult(5173, { platform: 'darwin' })).resolves.toEqual({
      status: 'degraded',
      platform: 'darwin',
      reasonCode: QUICK_OPS_PORT_PROCESS_PROBE_FAILED_REASON_CODE,
      recovery: 'lsof denied'
    })
  })
})
