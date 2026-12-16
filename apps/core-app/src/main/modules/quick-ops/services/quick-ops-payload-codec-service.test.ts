import type { FlowSession } from '@talex-touch/utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../utils/i18n-helper', () => ({
  t: (key: string) => key
}))

vi.mock('../quick-ops-runtime-host', () => ({
  parseDnsQuery: (text: string) => {
    const deep = text.startsWith('deep ')
    const host = text.replace(/^(deep\s+)?dns\s+/i, '').trim()
    return host ? { hostname: host, deep } : null
  },
  parseDurationMs: (text: string) => {
    const match = text.match(/(\d+)\s*m/i)
    return match ? Number(match[1]) * 60_000 : null
  },
  parsePortQuery: (text: string) => {
    const match = text.match(/port\s+(\d+)/i)
    return match ? Number(match[1]) : null
  },
  parseQuickOpsQuery: (text: string) =>
    text.includes('pomodoro 30m/10m')
      ? {
          action: 'pomodoro-start',
          durationMs: 30 * 60_000,
          breakDurationMs: 10 * 60_000,
          pomodoroCycles: 4,
          pomodoroMode: 'cycle'
        }
      : null,
  resolveFileBase64Path: (text: string) => (text.startsWith('base64 ') ? text.slice(7) : null),
  resolveFileHashPath: (text: string) => (text.startsWith('hash ') ? text.slice(5) : null),
  resolveFilePathTarget: (text: string) => (text.startsWith('path ') ? text.slice(5) : null)
}))

vi.mock('../quick-ops-session-manager', () => ({
  formatDuration: (ms: number) => `${Math.round(ms / 1000)}s`,
  formatInterfaceDuration: (ms: number) => `${Math.round(ms / 1000)}s`,
  getQuickOpsSessionTitle: (session: { kind: string }) => `title:${session.kind}`,
  getSessionDisplayDurationMs: (session: { durationMs?: number }) => session.durationMs ?? 0
}))

import {
  createQuickOpsSessionSnapshot,
  createStopwatchFlowState,
  formatQuickOpsText,
  normalizeQuickOpsAuditLimit,
  resolveFlowClipboardPayload,
  resolveFlowDirectoryUsageOptions,
  resolveFlowDnsQueryRequest,
  resolveFlowDurationMs,
  resolveFlowFormatTextRequest,
  resolveFlowNotificationRequest,
  resolveFlowPomodoroOptions,
  resolveFlowPortRequest,
  resolveFlowPublicIpOptIn,
  resolveFlowScreenCleanOptions,
  resolveQuickOpsAuditDecision,
  resolveQuickOpsAuditReason,
  resolveQuickOpsDnsQueryRequest,
  resolveQuickOpsFormatTextPayload,
  resolveQuickOpsPortStatusPort
} from './quick-ops-payload-codec-service'

function makeSession(data: unknown, targetId = 'test-target'): FlowSession {
  return {
    sessionId: 'sess-1',
    sourcePluginId: 'caller',
    targetId,
    payload: { type: 'json', data },
    state: 'delivered',
    createdAt: Date.now()
  } as unknown as FlowSession
}

describe('quick-ops-payload-codec-service', () => {
  it('normalizes audit limits, decisions, and reasons', () => {
    expect(normalizeQuickOpsAuditLimit(undefined)).toBe(20)
    expect(normalizeQuickOpsAuditLimit(0)).toBe(1)
    expect(normalizeQuickOpsAuditLimit(999)).toBe(100)
    expect(normalizeQuickOpsAuditLimit(7.8)).toBe(7)

    expect(resolveQuickOpsAuditDecision({ blocked: true })).toBe('blocked')
    expect(resolveQuickOpsAuditDecision({ state: 'degraded' })).toBe('degraded')
    expect(resolveQuickOpsAuditDecision({ degradedReason: 'invalid-port' })).toBe('degraded')
    expect(resolveQuickOpsAuditDecision({ state: 'ready' })).toBe('delivered')

    expect(resolveQuickOpsAuditReason({ degradedReason: 'invalid-port' })).toBe('invalid-port')
    expect(resolveQuickOpsAuditReason({ degradedReason: 42 })).toBeUndefined()
  })

  it('builds session snapshots and stopwatch flow states', () => {
    const snapshot = createQuickOpsSessionSnapshot({
      id: 'sw-1',
      kind: 'stopwatch',
      startedAt: 1000,
      durationMs: 12_000,
      laps: [3000, 7000]
    } as never)

    expect(snapshot).toMatchObject({
      id: 'sw-1',
      kind: 'stopwatch',
      title: 'title:stopwatch',
      state: 'running',
      displayDurationMs: 12_000,
      displayDurationText: '12s',
      lapCount: 2,
      lastLapMs: 7000,
      lastLapText: '7s'
    })

    expect(createStopwatchFlowState(null)).toEqual({})
    expect(
      createStopwatchFlowState({
        id: 'sw-1',
        kind: 'stopwatch',
        startedAt: 1000,
        durationMs: 5000,
        pausedAt: 6000,
        laps: [2000]
      } as never)
    ).toEqual({
      elapsedMs: 5000,
      elapsedText: '5s',
      paused: true,
      lapCount: 1,
      lastLapMs: 2000,
      lastLapText: '2s'
    })
  })

  it('resolves duration, port, dns, directory usage, and public-ip opt-in payloads', () => {
    expect(resolveFlowDurationMs(makeSession({ durationMs: 5000 }))).toBe(5000)
    expect(resolveFlowDurationMs(makeSession({ durationSeconds: 12 }))).toBe(12_000)
    expect(resolveFlowDurationMs(makeSession({ durationMinutes: 2 }))).toBe(120_000)
    expect(resolveFlowDurationMs(makeSession('15m'))).toBe(900_000)

    expect(resolveFlowPortRequest(makeSession(3000))).toEqual({ port: 3000 })
    expect(resolveQuickOpsPortStatusPort({ port: '8080' })).toBe(8080)
    expect(resolveQuickOpsPortStatusPort({ text: 'port 5173' })).toBe(5173)

    expect(
      resolveFlowDnsQueryRequest(makeSession({ hostname: 'example.com', deep: true }))
    ).toEqual({ hostname: 'example.com', text: undefined, deep: true })
    expect(resolveQuickOpsDnsQueryRequest({ hostname: 'example.com', deep: true })).toEqual({
      hostname: 'example.com',
      deep: true
    })

    expect(resolveFlowDirectoryUsageOptions(makeSession('深度扫描'))).toEqual({ deep: true })
    expect(resolveFlowDirectoryUsageOptions(makeSession({ recursive: true }))).toEqual({
      deep: true
    })

    expect(resolveFlowPublicIpOptIn(makeSession({}))).toBe(false)
    expect(resolveFlowPublicIpOptIn(makeSession({ optIn: true }))).toBe(true)
  })

  it('resolves pomodoro, screen-clean, notification, clipboard, and format-text codecs', () => {
    expect(resolveFlowPomodoroOptions(makeSession('pomodoro 30m/10m'))).toEqual({
      durationMs: 30 * 60_000,
      breakDurationMs: 10 * 60_000,
      cycles: 4,
      longBreakDurationMs: undefined,
      longBreakEveryCycles: undefined,
      mode: 'cycle'
    })

    expect(
      resolveFlowScreenCleanOptions(makeSession({ durationSeconds: 45, color: '白底' }))
    ).toEqual({
      durationMs: 45_000,
      screenMode: 'white'
    })

    expect(
      resolveFlowNotificationRequest(
        makeSession({ title: '  Alert  ', text: 'Done', level: 'success', silent: true })
      )
    ).toEqual({
      title: 'Alert',
      message: 'Done',
      level: 'success',
      system: { silent: true }
    })

    const oversized = 'a'.repeat(16 * 1024 + 5)
    expect(resolveFlowClipboardPayload(makeSession({ value: oversized }))).toEqual({
      text: 'a'.repeat(16 * 1024),
      truncated: true
    })
    expect(resolveFlowClipboardPayload(makeSession({ text: '' }))).toBeNull()

    const fmtReq = resolveFlowFormatTextRequest(
      makeSession({ text: 'helloWorld Example', mode: '驼峰' })
    )
    const fmtPayload = resolveQuickOpsFormatTextPayload(fmtReq)
    expect(fmtPayload).toEqual({
      text: 'helloWorld Example',
      mode: 'camel',
      truncated: false
    })
    expect(formatQuickOpsText('helloWorld Example', 'camel')).toBe('helloWorldExample')
    expect(formatQuickOpsText('helloWorld Example', 'snake')).toBe('hello_world_example')
    expect(formatQuickOpsText('helloWorld Example', 'kebab')).toBe('hello-world-example')
    expect(formatQuickOpsText('hello', 'upper')).toBe('HELLO')
    expect(formatQuickOpsText('HELLO', 'lower')).toBe('hello')
  })
})
