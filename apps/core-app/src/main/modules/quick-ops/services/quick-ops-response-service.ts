import type {
  QuickOpsBatteryStatusGetResponse,
  QuickOpsCommonDirectoryGetRequest,
  QuickOpsCommonDirectoryGetResponse,
  QuickOpsDiagnosticsGetResponse,
  QuickOpsDirectoryUsageGetRequest,
  QuickOpsDirectoryUsageGetResponse,
  QuickOpsDiskSpaceGetResponse,
  QuickOpsDnsQueryGetRequest,
  QuickOpsDnsQueryGetResponse,
  QuickOpsFileBase64GetRequest,
  QuickOpsFileBase64GetResponse,
  QuickOpsFileHashGetRequest,
  QuickOpsFileHashGetResponse,
  QuickOpsFormatTextGetRequest,
  QuickOpsFormatTextGetResponse,
  QuickOpsNetworkStatusGetResponse,
  QuickOpsPathFormatGetRequest,
  QuickOpsPathFormatGetResponse,
  QuickOpsPortStatusGetRequest,
  QuickOpsPortStatusGetResponse,
  QuickOpsQueryLocalIpGetResponse,
  QuickOpsRecentDownloadGetResponse,
  QuickOpsSessionsGetResponse,
  QuickOpsSystemInfoGetResponse,
  QuickOpsSystemProxyGetResponse
} from '@talex-touch/utils/transport/events/types'
import { t } from '../../../utils/i18n-helper'
import {
  computeFileHashes,
  createBatteryStatusInfo,
  createDirectoryUsageInfo,
  createDiskSpaceInfo,
  createDnsQueryInfo,
  createFilePathInfo,
  createNetworkStatusInfo,
  createPortReleaseCommand,
  createSystemInfo,
  createSystemProxyInfo,
  encodeFileBase64,
  findRecentDownloadFile,
  formatBatteryStatusInfo,
  formatDiagnosticsInfo,
  formatDirectoryUsageInfo,
  formatDiskSpaceInfo,
  formatDnsQueryInfo,
  formatLocalIpInfo,
  formatNetworkStatusInfo,
  formatSystemInfo,
  formatSystemProxyInfo,
  getLocalIpAddresses,
  isValidTcpPort,
  probeLocalTcpPort,
  quickOpsRuntime,
  resolveCommonDirectory
} from '../quick-ops-runtime-host'
import { formatQuickOpsSessionSnapshots } from '../quick-ops-session-manager'
import {
  createQuickOpsSessionSnapshot,
  formatQuickOpsText,
  resolveQuickOpsCommonDirectoryQuery,
  resolveQuickOpsDnsQueryRequest,
  resolveQuickOpsFileBase64Path,
  resolveQuickOpsFileHashPath,
  resolveQuickOpsFormatTextPayload,
  resolveQuickOpsPathFormatTarget,
  resolveQuickOpsPortStatusPort
} from './quick-ops-payload-codec-service'

export function createQuickOpsSystemInfoResponse(): QuickOpsSystemInfoGetResponse {
  const systemInfo = createSystemInfo()
  return {
    text: formatSystemInfo(systemInfo),
    systemInfo
  }
}

export function createQuickOpsDiagnosticsResponse(): QuickOpsDiagnosticsGetResponse {
  const diagnostics = quickOpsRuntime.getDiagnosticsInfo()
  return {
    text: formatDiagnosticsInfo(diagnostics),
    diagnostics
  }
}

export async function createQuickOpsDiskSpaceResponse(): Promise<QuickOpsDiskSpaceGetResponse> {
  const diskSpace = await createDiskSpaceInfo()
  if ('degradedReason' in diskSpace) {
    return {
      state: 'degraded',
      degradedReason: diskSpace.degradedReason,
      message: diskSpace.message
    }
  }

  return {
    state: 'ready',
    text: formatDiskSpaceInfo(diskSpace),
    diskSpace
  }
}

export async function createQuickOpsDirectoryUsageResponse(
  request: QuickOpsDirectoryUsageGetRequest | void
): Promise<QuickOpsDirectoryUsageGetResponse> {
  const deep = request?.deep === true
  const directoryUsage = await createDirectoryUsageInfo(undefined, { deep })
  if ('degradedReason' in directoryUsage) {
    return {
      state: 'degraded',
      degradedReason: directoryUsage.degradedReason,
      message: directoryUsage.message,
      path: directoryUsage.path,
      scanDepth: deep ? 3 : 1
    }
  }

  return {
    state: 'ready',
    text: formatDirectoryUsageInfo(directoryUsage),
    directoryUsage
  }
}

export function createQuickOpsNetworkStatusResponse(): QuickOpsNetworkStatusGetResponse {
  const networkStatus = createNetworkStatusInfo()
  return {
    text: formatNetworkStatusInfo(networkStatus),
    networkStatus
  }
}

export function createQuickOpsQueryLocalIpResponse(): QuickOpsQueryLocalIpGetResponse {
  const addresses = getLocalIpAddresses()
  return {
    text: formatLocalIpInfo(addresses),
    addresses,
    degradedReason: addresses.length > 0 ? undefined : 'local-ip-unavailable'
  }
}

export async function createQuickOpsPortStatusResponse(
  request: QuickOpsPortStatusGetRequest
): Promise<QuickOpsPortStatusGetResponse> {
  const port = resolveQuickOpsPortStatusPort(request)
  if (!port || !isValidTcpPort(port)) {
    return {
      state: 'degraded',
      available: false,
      port,
      degradedReason: 'invalid-port'
    }
  }

  const probe = await probeLocalTcpPort(port)
  // A probe that failed for another reason than the port being taken (`EACCES` on a privileged
  // port, say) says nothing about who holds it.
  const probeFailed = probe.degradedReason === 'port-probe-failed'
  return {
    state: probe.available ? 'available' : probeFailed ? 'degraded' : 'occupied',
    available: probe.available,
    port: probe.port,
    host: probe.host,
    process: probe.process,
    releaseCommand: probe.process ? createPortReleaseCommand(probe.process) : undefined,
    degradedReason: probe.degradedReason,
    errorCode: probe.errorCode
  }
}

export async function createQuickOpsDnsQueryResponse(
  request: QuickOpsDnsQueryGetRequest
): Promise<QuickOpsDnsQueryGetResponse> {
  const query = resolveQuickOpsDnsQueryRequest(request)
  if (!query) {
    return {
      state: 'degraded',
      degradedReason: 'dns-query-invalid-hostname',
      message: t('quickOps.errors.invalidHostname')
    }
  }

  const dnsQuery = await createDnsQueryInfo(query.hostname, query.deep)
  if ('degradedReason' in dnsQuery) {
    return {
      state: 'degraded',
      hostname: query.hostname,
      deep: query.deep,
      degradedReason: dnsQuery.degradedReason,
      message: dnsQuery.message
    }
  }

  return {
    state: 'resolved',
    text: formatDnsQueryInfo(dnsQuery),
    dnsQuery
  }
}

export async function createQuickOpsFileHashResponse(
  request: QuickOpsFileHashGetRequest
): Promise<QuickOpsFileHashGetResponse> {
  const filePath = resolveQuickOpsFileHashPath(request)
  if (!filePath) {
    return {
      state: 'degraded',
      degradedReason: 'file-hash-missing-file',
      message: t('quickOps.errors.fileHashMissingFile')
    }
  }

  const result = await computeFileHashes(filePath)
  if ('degradedReason' in result) {
    return {
      state: 'degraded',
      path: filePath,
      degradedReason: result.degradedReason,
      message: result.message
    }
  }

  return {
    state: 'hashed',
    path: result.path,
    fileName: result.fileName,
    size: result.size,
    hashes: {
      md5: result.md5,
      sha1: result.sha1,
      sha256: result.sha256
    },
    text: [`MD5 ${result.md5}`, `SHA1 ${result.sha1}`, `SHA256 ${result.sha256}`].join('\n'),
    fileHash: result
  }
}

export async function createQuickOpsFileBase64Response(
  request: QuickOpsFileBase64GetRequest
): Promise<QuickOpsFileBase64GetResponse> {
  const filePath = resolveQuickOpsFileBase64Path(request)
  if (!filePath) {
    return {
      state: 'degraded',
      degradedReason: 'file-base64-missing-file',
      message: t('quickOps.errors.fileBase64MissingFile')
    }
  }

  const result = await encodeFileBase64(filePath)
  if ('degradedReason' in result) {
    return {
      state: 'degraded',
      path: filePath,
      degradedReason: result.degradedReason,
      message: result.message
    }
  }

  return {
    state: 'encoded',
    path: result.path,
    fileName: result.fileName,
    size: result.size,
    base64: result.base64,
    text: result.base64,
    fileBase64: result
  }
}

export async function createQuickOpsRecentDownloadResponse(): Promise<QuickOpsRecentDownloadGetResponse> {
  const result = await findRecentDownloadFile()
  if ('degradedReason' in result) {
    return {
      state: 'degraded',
      degradedReason: result.degradedReason,
      message: result.message
    }
  }

  return {
    state: 'found',
    path: result.path,
    fileName: result.fileName,
    size: result.size,
    modifiedAt: result.modifiedAt,
    text: `${result.fileName}\n${result.path}`,
    recentDownload: result
  }
}

export function createQuickOpsCommonDirectoryResponse(
  request?: QuickOpsCommonDirectoryGetRequest
): QuickOpsCommonDirectoryGetResponse {
  const directory = resolveCommonDirectory(resolveQuickOpsCommonDirectoryQuery(request))
  return {
    state: 'resolved',
    directoryId: directory.id,
    title: directory.title,
    subtitle: directory.subtitle,
    path: directory.path,
    text: `${directory.title}\n${directory.path}`,
    commonDirectory: directory
  }
}

export function createQuickOpsPathFormatResponse(
  request: QuickOpsPathFormatGetRequest
): QuickOpsPathFormatGetResponse {
  const filePath = resolveQuickOpsPathFormatTarget(request)
  if (!filePath) {
    return {
      state: 'degraded',
      degradedReason: 'file-path-missing-file',
      message: t('quickOps.errors.filePathMissingFile')
    }
  }

  const info = createFilePathInfo(filePath)
  const text = [info.path, info.shellPath, info.fileUrl, info.windowsPath, info.wslPath].filter(
    (item): item is string => Boolean(item)
  )

  return {
    state: 'formatted',
    path: info.path,
    fileName: info.fileName,
    formats: {
      raw: info.path,
      shell: info.shellPath,
      fileUrl: info.fileUrl,
      windows: info.windowsPath,
      wsl: info.wslPath
    },
    text: text.join('\n'),
    pathFormat: info
  }
}

export function createQuickOpsFormatTextResponse(
  request: QuickOpsFormatTextGetRequest
): QuickOpsFormatTextGetResponse {
  const payload = resolveQuickOpsFormatTextPayload(request)
  if (!payload) {
    return {
      state: 'skipped',
      degradedReason: 'missing-text'
    }
  }

  const output = formatQuickOpsText(payload.text, payload.mode)
  return {
    state: 'formatted',
    mode: payload.mode,
    inputCharCount: payload.text.length,
    outputCharCount: output.length,
    truncated: payload.truncated,
    text: output
  }
}

export async function createQuickOpsBatteryStatusResponse(): Promise<QuickOpsBatteryStatusGetResponse> {
  const batteryStatus = await createBatteryStatusInfo()
  if ('degradedReason' in batteryStatus) {
    return {
      state: 'degraded',
      degradedReason: batteryStatus.degradedReason,
      message: batteryStatus.message
    }
  }

  return {
    state: 'ready',
    text: formatBatteryStatusInfo(batteryStatus),
    batteryStatus
  }
}

export async function createQuickOpsSystemProxyResponse(): Promise<QuickOpsSystemProxyGetResponse> {
  const systemProxy = await createSystemProxyInfo()
  return {
    state: systemProxy.status === 'degraded' ? 'degraded' : 'ready',
    text: formatSystemProxyInfo(systemProxy),
    systemProxy,
    degradedReason: systemProxy.degradedReason,
    message: systemProxy.degradedMessage
  }
}

export function createQuickOpsSessionsResponse(): QuickOpsSessionsGetResponse {
  const sessions = quickOpsRuntime.listSessions().map(createQuickOpsSessionSnapshot)
  return {
    state: sessions.length > 0 ? 'running' : 'idle',
    count: sessions.length,
    sessions,
    text: formatQuickOpsSessionSnapshots(sessions)
  }
}
