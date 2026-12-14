import type { FlowSession } from '@talex-touch/utils'
import type { FlowNotificationRequest } from './quick-ops-payload-codec-service'
import {
  createTempDirectory,
  createTempTextFile,
  formatQuickOpsCapabilityInfo,
  lookupPublicIp,
  quickOpsRuntime,
  resolveCommonDirectory
} from '../quick-ops-runtime-host'
import { formatDuration } from '../quick-ops-session-manager'
import {
  createStopwatchFlowState,
  resolveFlowCommonDirectoryQuery,
  resolveFlowCommonDirectoryRequest,
  resolveFlowDirectoryUsageOptions,
  resolveFlowDnsQueryRequest,
  resolveFlowDurationMs,
  resolveFlowFileBase64Request,
  resolveFlowFileHashRequest,
  resolveFlowFormatTextRequest,
  resolveFlowNotificationRequest,
  resolveFlowPathFormatRequest,
  resolveFlowPomodoroOptions,
  resolveFlowPortRequest,
  resolveFlowPublicIpOptIn,
  resolveFlowScreenCleanOptions,
  resolveFlowTempDirectoryName,
  resolveFlowTempTextContent
} from './quick-ops-payload-codec-service'
import {
  createQuickOpsBatteryStatusResponse,
  createQuickOpsCommonDirectoryResponse,
  createQuickOpsDiagnosticsResponse,
  createQuickOpsDirectoryUsageResponse,
  createQuickOpsDiskSpaceResponse,
  createQuickOpsDnsQueryResponse,
  createQuickOpsFileBase64Response,
  createQuickOpsFileHashResponse,
  createQuickOpsFormatTextResponse,
  createQuickOpsNetworkStatusResponse,
  createQuickOpsPathFormatResponse,
  createQuickOpsPortStatusResponse,
  createQuickOpsQueryLocalIpResponse,
  createQuickOpsRecentDownloadResponse,
  createQuickOpsSessionsResponse,
  createQuickOpsSystemInfoResponse,
  createQuickOpsSystemProxyResponse
} from './quick-ops-response-service'

export interface QuickOpsPolicyCategoryRule {
  targetIds: ReadonlySet<string>
  reason: string
  message: string
}

export interface QuickOpsFlowDeliveryDeps {
  acknowledgeFlow: (session: FlowSession, ackPayload: Record<string, unknown>) => void
  acknowledgeDegraded: (
    session: FlowSession,
    kind: string,
    degradedReason: string,
    message?: string
  ) => void
  openPath: (targetPath: string) => Promise<string>
  showNotification: (request: FlowNotificationRequest) => { id: string }
}

export function findBlockedQuickOpsPolicyRule(
  targetId: string,
  rules: readonly QuickOpsPolicyCategoryRule[]
): QuickOpsPolicyCategoryRule | null {
  const matchingRules = rules.filter((rule) => rule.targetIds.has(targetId))
  if (matchingRules.length === 0) return null

  const capabilities = quickOpsRuntime.getCapabilityInfo()
  for (const rule of matchingRules) {
    const blocked = capabilities.entries.some(
      (entry) => entry.status === 'disabled' && entry.reason === rule.reason
    )
    if (blocked) return rule
  }
  return null
}

export async function dispatchQuickOpsFlowDelivery(
  session: FlowSession,
  deps: QuickOpsFlowDeliveryDeps
): Promise<void> {
  switch (session.targetId) {
    case 'system-info':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.systemInfo',
        ...createQuickOpsSystemInfoResponse()
      })
      return

    case 'sessions':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.sessions',
        ...createQuickOpsSessionsResponse()
      })
      return

    case 'stop-all-sessions': {
      const { sessions } = createQuickOpsSessionsResponse()
      const stopped = quickOpsRuntime.stopAllSessions()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.stopAllSessions',
        state: stopped > 0 ? 'stopped' : 'idle',
        stopped,
        sessions,
        text:
          stopped > 0
            ? `Stopped ${stopped} QuickOps session${stopped === 1 ? '' : 's'}`
            : 'QuickOps sessions: idle'
      })
      return
    }

    case 'tuff-diagnostics':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.tuffDiagnostics',
        ...createQuickOpsDiagnosticsResponse()
      })
      return

    case 'disk-space':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.diskSpace',
        ...(await createQuickOpsDiskSpaceResponse())
      })
      return

    case 'directory-usage':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.directoryUsage',
        ...(await createQuickOpsDirectoryUsageResponse(resolveFlowDirectoryUsageOptions(session)))
      })
      return

    case 'network-status':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.networkStatus',
        ...createQuickOpsNetworkStatusResponse()
      })
      return

    case 'battery-status':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.batteryStatus',
        ...(await createQuickOpsBatteryStatusResponse())
      })
      return

    case 'system-proxy':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.systemProxy',
        ...(await createQuickOpsSystemProxyResponse())
      })
      return

    case 'public-ip':
      await handlePublicIpDelivery(session, deps)
      return

    case 'query-local-ip':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.queryLocalIp',
        ...createQuickOpsQueryLocalIpResponse()
      })
      return

    case 'port-status':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.portStatus',
        ...(await createQuickOpsPortStatusResponse(resolveFlowPortRequest(session)))
      })
      return

    case 'dns-query':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.dnsQuery',
        ...(await createQuickOpsDnsQueryResponse(resolveFlowDnsQueryRequest(session)))
      })
      return

    case 'file-hash':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.fileHash',
        ...(await createQuickOpsFileHashResponse(resolveFlowFileHashRequest(session)))
      })
      return

    case 'file-base64':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.fileBase64',
        ...(await createQuickOpsFileBase64Response(resolveFlowFileBase64Request(session)))
      })
      return

    case 'recent-download':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.recentDownload',
        ...(await createQuickOpsRecentDownloadResponse())
      })
      return

    case 'common-directory':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.commonDirectory',
        ...createQuickOpsCommonDirectoryResponse(resolveFlowCommonDirectoryRequest(session))
      })
      return

    case 'path-format':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.pathFormat',
        ...createQuickOpsPathFormatResponse(resolveFlowPathFormatRequest(session))
      })
      return

    case 'temp-text-file':
      await handleTempTextFileDelivery(session, deps)
      return

    case 'temp-directory':
      await handleTempDirectoryDelivery(session, deps)
      return

    case 'keep-awake': {
      const keepAwake = quickOpsRuntime.startKeepAwake(resolveFlowDurationMs(session))
      deps.acknowledgeFlow(session, {
        kind: 'quickops.keepAwake',
        state: 'started',
        durationMs: keepAwake.durationMs,
        durationText: formatDuration(keepAwake.durationMs),
        expiresAt: keepAwake.expiresAt
      })
      return
    }

    case 'system-awake': {
      const systemAwake = quickOpsRuntime.startSystemAwake(resolveFlowDurationMs(session))
      deps.acknowledgeFlow(session, {
        kind: 'quickops.systemAwake',
        state: 'started',
        durationMs: systemAwake.durationMs,
        durationText: formatDuration(systemAwake.durationMs),
        expiresAt: systemAwake.expiresAt
      })
      return
    }

    case 'start-timer': {
      const timer = quickOpsRuntime.startTimer(resolveFlowDurationMs(session))
      deps.acknowledgeFlow(session, {
        kind: 'quickops.startTimer',
        state: 'started',
        durationMs: timer.durationMs,
        durationText: formatDuration(timer.durationMs),
        expiresAt: timer.expiresAt
      })
      return
    }

    case 'pause-timer': {
      const timer = quickOpsRuntime.pauseTimer()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.pauseTimer',
        state: timer ? 'paused' : 'not-running',
        paused: Boolean(timer),
        remainingMs: timer?.remainingMs
      })
      return
    }

    case 'resume-timer': {
      const timer = quickOpsRuntime.resumeTimer()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.resumeTimer',
        state: timer ? 'resumed' : 'not-running',
        resumed: Boolean(timer),
        durationMs: timer?.durationMs,
        durationText: timer ? formatDuration(timer.durationMs) : undefined,
        expiresAt: timer?.expiresAt
      })
      return
    }

    case 'start-pomodoro': {
      const options = resolveFlowPomodoroOptions(session)
      const pomodoro = quickOpsRuntime.startPomodoro(
        options.durationMs,
        options.mode,
        options.breakDurationMs,
        options.cycles,
        options.longBreakDurationMs,
        options.longBreakEveryCycles
      )
      deps.acknowledgeFlow(session, {
        kind: 'quickops.startPomodoro',
        state: 'started',
        mode: pomodoro.pomodoro?.mode ?? options.mode,
        phase: pomodoro.pomodoro?.phase,
        cycle: pomodoro.pomodoro?.cycle,
        totalCycles: pomodoro.pomodoro?.totalCycles,
        durationMs: pomodoro.durationMs,
        durationText: formatDuration(pomodoro.durationMs),
        breakDurationMs: pomodoro.pomodoro?.breakDurationMs,
        longBreakDurationMs: pomodoro.pomodoro?.longBreakDurationMs,
        longBreakEveryCycles: pomodoro.pomodoro?.longBreakEveryCycles,
        expiresAt: pomodoro.expiresAt
      })
      return
    }

    case 'pause-pomodoro': {
      const pomodoro = quickOpsRuntime.pausePomodoro()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.pausePomodoro',
        state: pomodoro ? 'paused' : 'not-running',
        paused: Boolean(pomodoro),
        remainingMs: pomodoro?.remainingMs,
        phase: pomodoro?.pomodoro?.phase,
        cycle: pomodoro?.pomodoro?.cycle
      })
      return
    }

    case 'resume-pomodoro': {
      const pomodoro = quickOpsRuntime.resumePomodoro()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.resumePomodoro',
        state: pomodoro ? 'resumed' : 'not-running',
        resumed: Boolean(pomodoro),
        phase: pomodoro?.pomodoro?.phase,
        cycle: pomodoro?.pomodoro?.cycle,
        durationMs: pomodoro?.durationMs,
        durationText: pomodoro ? formatDuration(pomodoro.durationMs) : undefined,
        expiresAt: pomodoro?.expiresAt
      })
      return
    }

    case 'clean-screen': {
      const options = resolveFlowScreenCleanOptions(session)
      const screenClean = quickOpsRuntime.startScreenClean(options.durationMs, options.screenMode)
      deps.acknowledgeFlow(session, {
        kind: 'quickops.cleanScreen',
        state: 'started',
        durationMs: screenClean.durationMs,
        durationText: formatDuration(screenClean.durationMs),
        screenMode: screenClean.screenMode,
        windowCount: screenClean.windows?.length ?? 0,
        expiresAt: screenClean.expiresAt
      })
      return
    }

    case 'stop-clean-screen': {
      const stopped = quickOpsRuntime.stopScreenClean()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.stopCleanScreen',
        stopped,
        state: stopped ? 'stopped' : 'not-running'
      })
      return
    }

    case 'start-stopwatch': {
      const stopwatch = quickOpsRuntime.startStopwatch()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.startStopwatch',
        state: 'started',
        ...createStopwatchFlowState(stopwatch)
      })
      return
    }

    case 'pause-stopwatch': {
      const stopwatch = quickOpsRuntime.pauseStopwatch()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.pauseStopwatch',
        state: stopwatch ? 'paused' : 'not-running',
        paused: Boolean(stopwatch),
        ...createStopwatchFlowState(stopwatch)
      })
      return
    }

    case 'resume-stopwatch': {
      const stopwatch = quickOpsRuntime.resumeStopwatch()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.resumeStopwatch',
        state: stopwatch ? 'resumed' : 'not-running',
        resumed: Boolean(stopwatch),
        ...createStopwatchFlowState(stopwatch)
      })
      return
    }

    case 'lap-stopwatch': {
      const stopwatch = quickOpsRuntime.lapStopwatch()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.lapStopwatch',
        state: stopwatch ? 'recorded' : 'not-running',
        recorded: Boolean(stopwatch),
        ...createStopwatchFlowState(stopwatch)
      })
      return
    }

    case 'show-notification': {
      const request = resolveFlowNotificationRequest(session)
      const result = deps.showNotification(request)
      deps.acknowledgeFlow(session, {
        kind: 'quickops.showNotification',
        state: 'sent',
        notificationId: result.id,
        title: request.title,
        message: request.message,
        level: request.level
      })
      return
    }

    case 'format-text':
      deps.acknowledgeFlow(session, {
        kind: 'quickops.formatText',
        ...createQuickOpsFormatTextResponse(resolveFlowFormatTextRequest(session))
      })
      return

    case 'open-folder':
      await handleOpenFolderDelivery(session, deps)
      return

    case 'stop-keep-awake': {
      const stopped = quickOpsRuntime.stopKeepAwake()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.stopKeepAwake',
        stopped,
        state: stopped ? 'stopped' : 'not-running'
      })
      return
    }

    case 'stop-timer': {
      const stopped = quickOpsRuntime.stopTimer()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.stopTimer',
        stopped,
        state: stopped ? 'stopped' : 'not-running'
      })
      return
    }

    case 'stop-pomodoro': {
      const stopped = quickOpsRuntime.stopPomodoro()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.stopPomodoro',
        stopped,
        state: stopped ? 'stopped' : 'not-running'
      })
      return
    }

    case 'stop-system-awake': {
      const stopped = quickOpsRuntime.stopSystemAwake()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.stopSystemAwake',
        stopped,
        state: stopped ? 'stopped' : 'not-running'
      })
      return
    }

    case 'reset-stopwatch': {
      const stopped = quickOpsRuntime.resetStopwatch()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.resetStopwatch',
        reset: stopped,
        state: stopped ? 'reset' : 'not-running'
      })
      return
    }

    default: {
      const capabilities = quickOpsRuntime.getCapabilityInfo()
      deps.acknowledgeFlow(session, {
        kind: 'quickops.capabilities',
        text: formatQuickOpsCapabilityInfo(capabilities),
        capabilities
      })
    }
  }
}

async function handleOpenFolderDelivery(
  session: FlowSession,
  deps: QuickOpsFlowDeliveryDeps
): Promise<void> {
  const directory = resolveCommonDirectory(resolveFlowCommonDirectoryQuery(session))
  const errorMessage = await deps.openPath(directory.path)
  if (errorMessage) {
    deps.acknowledgeFlow(session, {
      kind: 'quickops.openFolder',
      state: 'failed',
      opened: false,
      directoryId: directory.id,
      path: directory.path,
      degradedReason: 'open-folder-failed',
      message: errorMessage
    })
    return
  }

  deps.acknowledgeFlow(session, {
    kind: 'quickops.openFolder',
    state: 'opened',
    opened: true,
    directoryId: directory.id,
    path: directory.path
  })
}

async function handleTempTextFileDelivery(
  session: FlowSession,
  deps: QuickOpsFlowDeliveryDeps
): Promise<void> {
  const result = await createTempTextFile(resolveFlowTempTextContent(session))
  if ('degradedReason' in result) {
    deps.acknowledgeDegraded(
      session,
      'quickops.tempTextFile',
      result.degradedReason,
      result.message
    )
    return
  }

  deps.acknowledgeFlow(session, {
    kind: 'quickops.tempTextFile',
    state: 'created',
    path: result.path,
    fileName: result.fileName,
    size: result.size,
    text: result.path
  })
}

async function handleTempDirectoryDelivery(
  session: FlowSession,
  deps: QuickOpsFlowDeliveryDeps
): Promise<void> {
  const result = await createTempDirectory(resolveFlowTempDirectoryName(session))
  if ('degradedReason' in result) {
    deps.acknowledgeDegraded(
      session,
      'quickops.tempDirectory',
      result.degradedReason,
      result.message
    )
    return
  }

  deps.acknowledgeFlow(session, {
    kind: 'quickops.tempDirectory',
    state: 'created',
    path: result.path,
    directoryName: result.directoryName,
    text: result.path
  })
}

async function handlePublicIpDelivery(
  session: FlowSession,
  deps: QuickOpsFlowDeliveryDeps
): Promise<void> {
  if (!resolveFlowPublicIpOptIn(session)) {
    deps.acknowledgeFlow(session, {
      kind: 'quickops.publicIp',
      state: 'disabled',
      degradedReason: 'public-ip-disabled',
      message: 'Public IP lookup requires explicit opt-in.'
    })
    return
  }

  const result = await lookupPublicIp()
  if ('degradedReason' in result) {
    deps.acknowledgeDegraded(session, 'quickops.publicIp', result.degradedReason, result.message)
    return
  }

  deps.acknowledgeFlow(session, {
    kind: 'quickops.publicIp',
    state: 'ready',
    address: result.address,
    source: result.source,
    text: `${result.address}\nSource: ${result.source}`
  })
}
