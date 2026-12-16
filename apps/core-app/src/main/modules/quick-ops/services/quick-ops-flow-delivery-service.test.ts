import type { FlowSession } from '@talex-touch/utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtimeMocks = vi.hoisted(() => ({
  getCapabilityInfo: vi.fn(),
  getDiagnosticsInfo: vi.fn(),
  listSessions: vi.fn(() => []),
  stopAllSessions: vi.fn(() => 0),
  startKeepAwake: vi.fn(),
  stopKeepAwake: vi.fn(),
  startSystemAwake: vi.fn(),
  stopSystemAwake: vi.fn(),
  startTimer: vi.fn(),
  pauseTimer: vi.fn(),
  resumeTimer: vi.fn(),
  stopTimer: vi.fn(),
  startPomodoro: vi.fn(),
  pausePomodoro: vi.fn(),
  resumePomodoro: vi.fn(),
  stopPomodoro: vi.fn(),
  startScreenClean: vi.fn(),
  stopScreenClean: vi.fn(),
  startStopwatch: vi.fn(),
  pauseStopwatch: vi.fn(),
  resumeStopwatch: vi.fn(),
  lapStopwatch: vi.fn(),
  resetStopwatch: vi.fn()
}))

const hostFnMocks = vi.hoisted(() => ({
  createTempDirectory: vi.fn(),
  createTempTextFile: vi.fn(),
  formatQuickOpsCapabilityInfo: vi.fn(() => 'cap-summary'),
  lookupPublicIp: vi.fn(),
  resolveCommonDirectory: vi.fn(() => ({ id: 'desktop', path: '/Users/test/Desktop' })),
  parseDurationMs: vi.fn(() => null),
  parseQuickOpsQuery: vi.fn(() => null)
}))

vi.mock('../../../utils/i18n-helper', () => ({
  t: (key: string) => key
}))

vi.mock('../quick-ops-runtime-host', () => ({
  ...hostFnMocks,
  quickOpsRuntime: runtimeMocks
}))

vi.mock('../quick-ops-session-manager', () => ({
  formatDuration: (ms: number) => `${Math.round(ms / 1000)}s`,
  formatInterfaceDuration: (ms: number) => `${Math.round(ms / 1000)}s`,
  formatQuickOpsSessionSnapshots: () => 'idle',
  getQuickOpsSessionTitle: () => 'Session',
  getSessionDisplayDurationMs: () => 3000
}))

import {
  dispatchQuickOpsFlowDelivery,
  findBlockedQuickOpsPolicyRule,
  type QuickOpsFlowDeliveryDeps,
  type QuickOpsPolicyCategoryRule
} from './quick-ops-flow-delivery-service'

function makeSession(targetId: string, data: unknown = {}): FlowSession {
  return {
    sessionId: `sess-${targetId}`,
    sourcePluginId: 'caller',
    targetId,
    payload: { type: 'json', data },
    state: 'delivered',
    createdAt: Date.now()
  } as unknown as FlowSession
}

describe('quick-ops-flow-delivery-service', () => {
  let deps: QuickOpsFlowDeliveryDeps

  beforeEach(() => {
    vi.clearAllMocks()
    deps = {
      acknowledgeFlow: vi.fn(),
      acknowledgeDegraded: vi.fn(),
      openPath: vi.fn(async () => ''),
      showNotification: vi.fn(() => ({ id: 'notif-1' }))
    }
  })

  it('evaluates policy rules in declaration order and short-circuits unmatched targets', () => {
    const rules: QuickOpsPolicyCategoryRule[] = [
      {
        targetIds: new Set(['temp-text-file']),
        reason: 'stateful-tools-disabled-by-policy',
        message: 'Stateful disabled'
      },
      {
        targetIds: new Set(['temp-text-file', 'file-hash']),
        reason: 'file-tools-disabled-by-policy',
        message: 'File disabled'
      }
    ]

    expect(findBlockedQuickOpsPolicyRule('capabilities', rules)).toBeNull()
    expect(runtimeMocks.getCapabilityInfo).not.toHaveBeenCalled()

    runtimeMocks.getCapabilityInfo.mockReturnValue({
      entries: [
        { status: 'disabled', reason: 'file-tools-disabled-by-policy' },
        { status: 'disabled', reason: 'stateful-tools-disabled-by-policy' }
      ]
    })
    expect(findBlockedQuickOpsPolicyRule('temp-text-file', rules)?.reason).toBe(
      'stateful-tools-disabled-by-policy'
    )
    expect(findBlockedQuickOpsPolicyRule('file-hash', rules)?.reason).toBe(
      'file-tools-disabled-by-policy'
    )
  })

  it('dispatches public-ip opt-in, degraded, and ready paths', async () => {
    await dispatchQuickOpsFlowDelivery(makeSession('public-ip', {}), deps)
    expect(deps.acknowledgeFlow).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: 'public-ip' }),
      expect.objectContaining({
        kind: 'quickops.publicIp',
        state: 'disabled',
        degradedReason: 'public-ip-disabled'
      })
    )

    hostFnMocks.lookupPublicIp.mockResolvedValueOnce({
      degradedReason: 'network-timeout',
      message: 'timed out'
    })
    await dispatchQuickOpsFlowDelivery(makeSession('public-ip', { optIn: true }), deps)
    expect(deps.acknowledgeDegraded).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: 'public-ip' }),
      'quickops.publicIp',
      'network-timeout',
      'timed out'
    )

    hostFnMocks.lookupPublicIp.mockResolvedValueOnce({
      address: '203.0.113.10',
      source: 'ipify'
    })
    await dispatchQuickOpsFlowDelivery(makeSession('public-ip', { confirmed: true }), deps)
    expect(deps.acknowledgeFlow).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetId: 'public-ip' }),
      expect.objectContaining({
        kind: 'quickops.publicIp',
        state: 'ready',
        address: '203.0.113.10'
      })
    )
  })

  it('dispatches open-folder success and failure, temp file degraded, and stateful timer/notification targets', async () => {
    await dispatchQuickOpsFlowDelivery(makeSession('open-folder', { folder: 'desktop' }), deps)
    expect(deps.openPath).toHaveBeenCalledWith('/Users/test/Desktop')
    expect(deps.acknowledgeFlow).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({ kind: 'quickops.openFolder', state: 'opened', opened: true })
    )

    vi.mocked(deps.openPath).mockResolvedValueOnce('permission denied')
    await dispatchQuickOpsFlowDelivery(makeSession('open-folder', { folder: 'desktop' }), deps)
    expect(deps.acknowledgeFlow).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({
        kind: 'quickops.openFolder',
        state: 'failed',
        degradedReason: 'open-folder-failed',
        message: 'permission denied'
      })
    )

    hostFnMocks.createTempTextFile.mockResolvedValueOnce({
      degradedReason: 'write-failed',
      message: 'disk full'
    })
    await dispatchQuickOpsFlowDelivery(makeSession('temp-text-file', { content: 'hello' }), deps)
    expect(deps.acknowledgeDegraded).toHaveBeenCalledWith(
      expect.any(Object),
      'quickops.tempTextFile',
      'write-failed',
      'disk full'
    )

    runtimeMocks.startTimer.mockReturnValueOnce({ durationMs: 60_000, expiresAt: 123456 })
    await dispatchQuickOpsFlowDelivery(makeSession('start-timer', { durationSeconds: 60 }), deps)
    expect(runtimeMocks.startTimer).toHaveBeenCalledWith(60_000)
    expect(deps.acknowledgeFlow).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({
        kind: 'quickops.startTimer',
        state: 'started',
        durationMs: 60_000,
        durationText: '60s'
      })
    )

    await dispatchQuickOpsFlowDelivery(
      makeSession('show-notification', { title: 'Hi', message: 'Body', level: 'warning' }),
      deps
    )
    expect(deps.showNotification).toHaveBeenCalledWith({
      title: 'Hi',
      message: 'Body',
      level: 'warning',
      system: undefined
    })

    runtimeMocks.getCapabilityInfo.mockReturnValueOnce({ enabled: true, entries: [] })
    await dispatchQuickOpsFlowDelivery(makeSession('capabilities'), deps)
    expect(deps.acknowledgeFlow).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.objectContaining({ kind: 'quickops.capabilities', text: 'cap-summary' })
    )
  })
})
