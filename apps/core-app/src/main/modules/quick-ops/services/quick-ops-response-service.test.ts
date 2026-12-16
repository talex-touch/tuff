import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeHostMocks = vi.hoisted(() => ({
  computeFileHashes: vi.fn(),
  createBatteryStatusInfo: vi.fn(),
  createDirectoryUsageInfo: vi.fn(),
  createDiskSpaceInfo: vi.fn(),
  createDnsQueryInfo: vi.fn(),
  createFilePathInfo: vi.fn(),
  createNetworkStatusInfo: vi.fn(),
  createPortReleaseCommand: vi.fn((proc: { pid: number }) => `kill -9 ${proc.pid}`),
  createSystemInfo: vi.fn(),
  createSystemProxyInfo: vi.fn(),
  encodeFileBase64: vi.fn(),
  findRecentDownloadFile: vi.fn(),
  formatBatteryStatusInfo: vi.fn(() => 'battery-text'),
  formatDiagnosticsInfo: vi.fn(() => 'diag-text'),
  formatDirectoryUsageInfo: vi.fn(() => 'dir-usage-text'),
  formatDiskSpaceInfo: vi.fn(() => 'disk-text'),
  formatDnsQueryInfo: vi.fn(() => 'dns-text'),
  formatLocalIpInfo: vi.fn(() => 'ip-text'),
  formatNetworkStatusInfo: vi.fn(() => 'net-text'),
  formatSystemInfo: vi.fn(() => 'sys-text'),
  formatSystemProxyInfo: vi.fn(() => 'proxy-text'),
  getLocalIpAddresses: vi.fn(),
  isValidTcpPort: vi.fn((port: number) => Number.isInteger(port) && port >= 1 && port <= 65535),
  parseDnsQuery: vi.fn((text: string) => {
    const match = text.match(/^(deep\s+)?dns\s+([a-z0-9.-]+)$/i)
    return match ? { hostname: match[2], deep: Boolean(match[1]) } : null
  }),
  parseDurationMs: vi.fn(),
  parsePortQuery: vi.fn(),
  parseQuickOpsQuery: vi.fn(),
  probeLocalTcpPort: vi.fn(),
  quickOpsRuntime: {
    getDiagnosticsInfo: vi.fn(),
    listSessions: vi.fn()
  },
  resolveCommonDirectory: vi.fn(),
  resolveFileBase64Path: vi.fn(),
  resolveFileHashPath: vi.fn(),
  resolveFilePathTarget: vi.fn()
}))

vi.mock('../../../utils/i18n-helper', () => ({
  t: (key: string) => key
}))

vi.mock('../quick-ops-runtime-host', () => runtimeHostMocks)

vi.mock('../quick-ops-session-manager', () => ({
  formatDuration: (ms: number) => `${ms}ms`,
  formatInterfaceDuration: (ms: number) => `${ms}ms`,
  formatQuickOpsSessionSnapshots: (sessions: unknown[]) => `count:${sessions.length}`,
  getQuickOpsSessionTitle: () => 'Timer',
  getSessionDisplayDurationMs: () => 1000
}))

import {
  createQuickOpsBatteryStatusResponse,
  createQuickOpsCommonDirectoryResponse,
  createQuickOpsDiskSpaceResponse,
  createQuickOpsDnsQueryResponse,
  createQuickOpsFileBase64Response,
  createQuickOpsFileHashResponse,
  createQuickOpsFormatTextResponse,
  createQuickOpsPathFormatResponse,
  createQuickOpsPortStatusResponse,
  createQuickOpsQueryLocalIpResponse,
  createQuickOpsSessionsResponse,
  createQuickOpsSystemInfoResponse,
  createQuickOpsSystemProxyResponse
} from './quick-ops-response-service'

describe('quick-ops-response-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('builds system info, local ip, common directory, and format text responses', () => {
    runtimeHostMocks.createSystemInfo.mockReturnValue({ platform: 'darwin' })
    expect(createQuickOpsSystemInfoResponse()).toEqual({
      text: 'sys-text',
      systemInfo: { platform: 'darwin' }
    })

    runtimeHostMocks.getLocalIpAddresses.mockReturnValue([])
    expect(createQuickOpsQueryLocalIpResponse()).toEqual({
      text: 'ip-text',
      addresses: [],
      degradedReason: 'local-ip-unavailable'
    })

    runtimeHostMocks.resolveCommonDirectory.mockReturnValue({
      id: 'downloads',
      title: 'Downloads',
      subtitle: 'User downloads',
      path: '/Users/test/Downloads'
    })
    expect(createQuickOpsCommonDirectoryResponse({ folder: 'downloads' })).toMatchObject({
      state: 'resolved',
      directoryId: 'downloads',
      path: '/Users/test/Downloads'
    })

    expect(createQuickOpsFormatTextResponse({})).toEqual({
      state: 'skipped',
      degradedReason: 'missing-text'
    })
    expect(createQuickOpsFormatTextResponse({ text: 'helloWorld', mode: 'kebab' })).toEqual({
      state: 'formatted',
      mode: 'kebab',
      inputCharCount: 10,
      outputCharCount: 11,
      truncated: false,
      text: 'hello-world'
    })
  })

  it('handles degraded and healthy port status, dns, file hash, base64, and path format responses', async () => {
    expect(await createQuickOpsPortStatusResponse({ port: 99999 })).toEqual({
      state: 'degraded',
      available: false,
      port: 99999,
      degradedReason: 'invalid-port'
    })

    runtimeHostMocks.probeLocalTcpPort.mockResolvedValue({
      available: false,
      port: 3000,
      host: '127.0.0.1',
      process: { pid: 123, command: 'node' }
    })
    expect(await createQuickOpsPortStatusResponse({ port: 3000 })).toMatchObject({
      state: 'occupied',
      available: false,
      port: 3000,
      releaseCommand: 'kill -9 123'
    })

    runtimeHostMocks.probeLocalTcpPort.mockResolvedValue({
      available: false,
      port: 80,
      host: '127.0.0.1',
      degradedReason: 'port-probe-failed',
      errorCode: 'EACCES'
    })
    expect(await createQuickOpsPortStatusResponse({ port: 80 })).toMatchObject({
      state: 'degraded',
      degradedReason: 'port-probe-failed',
      errorCode: 'EACCES'
    })

    expect(await createQuickOpsDnsQueryResponse({})).toEqual({
      state: 'degraded',
      degradedReason: 'dns-query-invalid-hostname',
      message: 'quickOps.errors.invalidHostname'
    })

    runtimeHostMocks.computeFileHashes.mockResolvedValue({
      path: '/tmp/a.txt',
      fileName: 'a.txt',
      size: 5,
      md5: 'm1',
      sha1: 's1',
      sha256: 's256'
    })
    expect(await createQuickOpsFileHashResponse({ path: '/tmp/a.txt' })).toMatchObject({
      state: 'hashed',
      hashes: { md5: 'm1', sha1: 's1', sha256: 's256' },
      text: 'MD5 m1\nSHA1 s1\nSHA256 s256'
    })

    expect(await createQuickOpsFileBase64Response({})).toEqual({
      state: 'degraded',
      degradedReason: 'file-base64-missing-file',
      message: 'quickOps.errors.fileBase64MissingFile'
    })

    runtimeHostMocks.createFilePathInfo.mockReturnValue({
      path: '/tmp/a.txt',
      fileName: 'a.txt',
      shellPath: "'/tmp/a.txt'",
      fileUrl: 'file:///tmp/a.txt'
    })
    expect(createQuickOpsPathFormatResponse({ path: '/tmp/a.txt' })).toMatchObject({
      state: 'formatted',
      text: "/tmp/a.txt\n'/tmp/a.txt'\nfile:///tmp/a.txt"
    })
  })

  it('handles degraded and ready responses for disk, battery, proxy, and sessions', async () => {
    runtimeHostMocks.createDiskSpaceInfo.mockResolvedValue({
      degradedReason: 'disk-failed',
      message: 'no access'
    })
    expect(await createQuickOpsDiskSpaceResponse()).toEqual({
      state: 'degraded',
      degradedReason: 'disk-failed',
      message: 'no access'
    })

    runtimeHostMocks.createBatteryStatusInfo.mockResolvedValue({ levelPercent: 80 })
    expect(await createQuickOpsBatteryStatusResponse()).toEqual({
      state: 'ready',
      text: 'battery-text',
      batteryStatus: { levelPercent: 80 }
    })

    runtimeHostMocks.createSystemProxyInfo.mockResolvedValue({
      status: 'degraded',
      degradedReason: 'proxy-timeout',
      degradedMessage: 'timed out'
    })
    expect(await createQuickOpsSystemProxyResponse()).toMatchObject({
      state: 'degraded',
      degradedReason: 'proxy-timeout',
      message: 'timed out'
    })

    runtimeHostMocks.quickOpsRuntime.listSessions.mockReturnValue([])
    expect(createQuickOpsSessionsResponse()).toEqual({
      state: 'idle',
      count: 0,
      sessions: [],
      text: 'count:0'
    })
  })
})
