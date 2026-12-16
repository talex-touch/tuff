// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RAW_MAIN_PROCESS_CHANNEL } from '../../../../shared/ipc/raw-channel'

const mocks = vi.hoisted(() => {
  const ipcListeners = new Map<string, (event: unknown, payload: unknown) => void>()
  const ipcOn = vi.fn((channel: string, listener: (event: unknown, payload: unknown) => void) => {
    ipcListeners.set(channel, listener)
  })
  const ipcSend = vi.fn()
  const reportPerfToMain = vi.fn()

  Object.defineProperty(window, 'electron', {
    configurable: true,
    writable: true,
    value: {
      ipcRenderer: {
        on: ipcOn,
        send: ipcSend
      }
    }
  })

  return {
    ipcListeners,
    ipcOn,
    ipcSend,
    reportPerfToMain
  }
})

vi.mock('~/modules/perf/perf-report', () => ({
  reportPerfToMain: mocks.reportPerfToMain
}))

import { detectChannelSendSuspension, touchChannel } from './channel-core'

describe('detectChannelSendSuspension', () => {
  it('flags timer-overshoot when duration exceeds timeoutMs + 1500ms', () => {
    expect(
      detectChannelSendSuspension({
        eventName: 'clipboard:get-history',
        durationMs: 147_333,
        wallDurationMs: 147_333,
        timeoutMs: 60_000,
        startedWhileHidden: false,
        freezeOccurred: false
      })
    ).toBe('timer-overshoot')
  })

  it('flags clock-skew when wall-clock and monotonic durations diverge across sleep', () => {
    expect(
      detectChannelSendSuspension({
        eventName: 'clipboard:get-history',
        durationMs: 2_200,
        wallDurationMs: 45_000,
        timeoutMs: 60_000,
        startedWhileHidden: false,
        freezeOccurred: false
      })
    ).toBe('clock-skew')
  })

  it('flags renderer-freeze when document fired freeze while request was in flight', () => {
    expect(
      detectChannelSendSuspension({
        eventName: 'clipboard:get-history',
        durationMs: 2_500,
        wallDurationMs: 2_500,
        timeoutMs: 60_000,
        startedWhileHidden: false,
        freezeOccurred: true
      })
    ).toBe('renderer-freeze')
  })

  it('flags hidden-background-telemetry only for sentry:record-performance started while hidden', () => {
    expect(
      detectChannelSendSuspension({
        eventName: 'sentry:record-performance',
        durationMs: 3_200,
        wallDurationMs: 3_200,
        timeoutMs: 60_000,
        startedWhileHidden: true,
        freezeOccurred: false
      })
    ).toBe('hidden-background-telemetry')

    expect(
      detectChannelSendSuspension({
        eventName: 'clipboard:get-history',
        durationMs: 3_200,
        wallDurationMs: 3_200,
        timeoutMs: 60_000,
        startedWhileHidden: true,
        freezeOccurred: false
      })
    ).toBeNull()
  })

  it('returns null for a genuine awake slow IPC request', () => {
    expect(
      detectChannelSendSuspension({
        eventName: 'clipboard:get-history',
        durationMs: 2_500,
        wallDurationMs: 2_500,
        timeoutMs: 60_000,
        startedWhileHidden: false,
        freezeOccurred: false
      })
    ).toBeNull()
  })
})

describe('touchChannel.send slow-IPC suspension suppression', () => {
  beforeEach(() => {
    mocks.ipcSend.mockClear()
    mocks.reportPerfToMain.mockClear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function emitMainReplyForLastSend(data: unknown = { ok: true }) {
    const sentPayload = mocks.ipcSend.mock.calls.at(-1)?.[1] as {
      name: string
      sync: { id: string; timeout: number; timeStamp: number }
    }
    const mainListener = mocks.ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)
    expect(mainListener).toBeTypeOf('function')
    mainListener?.(
      {},
      {
        code: 200,
        data,
        name: sentPayload.name,
        header: { status: 'reply', type: 'main' },
        sync: sentPayload.sync
      }
    )
  }

  it('suppresses channel.send.slow when reply arrives after OS sleep / timer overshoot', async () => {
    let monoNow = 1_000
    let wallNow = 1_700_000_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
    vi.spyOn(Date, 'now').mockImplementation(() => wallNow)

    const pending = touchChannel.send('clipboard:get-history', { page: 1 })
    monoNow += 147_333
    wallNow += 147_333
    emitMainReplyForLastSend({ items: [] })

    await expect(pending).resolves.toEqual({ items: [] })
    expect(mocks.reportPerfToMain).not.toHaveBeenCalled()
  })

  it('suppresses channel.send.slow when renderer freezes mid-request', async () => {
    let monoNow = 5_000
    let wallNow = 1_700_000_010_000
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
    vi.spyOn(Date, 'now').mockImplementation(() => wallNow)

    const pending = touchChannel.send('clipboard:get-history', { page: 1 })
    document.dispatchEvent(new Event('freeze'))
    monoNow += 2_500
    wallNow += 2_500
    emitMainReplyForLastSend({ items: [] })

    await expect(pending).resolves.toEqual({ items: [] })
    expect(mocks.reportPerfToMain).not.toHaveBeenCalled()
  })

  it('still reports genuine awake 2500ms slow IPC replies as error', async () => {
    let monoNow = 10_000
    let wallNow = 1_700_000_020_000
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
    vi.spyOn(Date, 'now').mockImplementation(() => wallNow)

    const pending = touchChannel.send('clipboard:get-history', { page: 1 })
    monoNow += 2_500
    wallNow += 2_500
    emitMainReplyForLastSend({ items: ['row'] })

    await expect(pending).resolves.toEqual({ items: ['row'] })
    expect(mocks.reportPerfToMain).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'channel.send.slow',
        eventName: 'clipboard:get-history',
        durationMs: 2_500,
        level: 'error',
        meta: expect.objectContaining({
          wallDurationMs: 2_500,
          startedWhileHidden: false,
          endedWhileHidden: false,
          pendingCount: 0
        })
      })
    )
  })

  it('sends fire-and-forget requests with header.noReply and no sync/timeout/slow logging', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')

    await expect(
      touchChannel.send(
        'app:analytics:perf-report',
        { kind: 'channel.send.slow', eventName: 'storage:app:save', durationMs: 800, at: 1 },
        { fireAndForget: true }
      )
    ).resolves.toBeUndefined()

    expect(mocks.ipcSend).toHaveBeenCalledTimes(1)
    const [channelName, envelope] = mocks.ipcSend.mock.calls[0] as [
      string,
      { name: string; sync?: unknown; header: { status: string; type: string; noReply?: boolean } }
    ]
    expect(channelName).toBe(RAW_MAIN_PROCESS_CHANNEL)
    expect(envelope.name).toBe('app:analytics:perf-report')
    expect(envelope.sync).toBeUndefined()
    expect(envelope.header).toEqual({ status: 'request', type: 'main', noReply: true })
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
    expect(mocks.reportPerfToMain).not.toHaveBeenCalled()
  })

  it('never logs slow warnings or re-reports telemetry for app:analytics:perf-report replies', async () => {
    let monoNow = 20_000
    let wallNow = 1_700_000_030_000
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
    vi.spyOn(Date, 'now').mockImplementation(() => wallNow)

    const pending = touchChannel.send('app:analytics:perf-report', {
      kind: 'channel.send.slow',
      eventName: 'storage:app:save',
      durationMs: 8_022,
      at: wallNow
    })
    monoNow += 800
    wallNow += 800
    emitMainReplyForLastSend(null)

    await expect(pending).resolves.toBeNull()
    expect(console.warn).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
    expect(mocks.reportPerfToMain).not.toHaveBeenCalled()
  })

  it('omits _originData when replying to main-initiated channel requests', async () => {
    const dispose = touchChannel.regChannel('renderer:echo-test', () => ({ ok: true }))
    try {
      const mainListener = mocks.ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)
      expect(mainListener).toBeTypeOf('function')
      mainListener?.(
        {},
        {
          code: 200,
          name: 'renderer:echo-test',
          data: { huge: 'x'.repeat(1024) },
          header: { status: 'request', type: 'main' },
          sync: { id: 'sync-1', timeStamp: Date.now(), timeout: 60_000 }
        }
      )

      expect(mocks.ipcSend).toHaveBeenCalledTimes(1)
      const [, replyEnvelope] = mocks.ipcSend.mock.calls[0] as [
        string,
        { header: Record<string, unknown>; data: unknown }
      ]
      expect(replyEnvelope.data).toEqual({ ok: true })
      expect(replyEnvelope.header._originData).toBeUndefined()
    } finally {
      dispose()
    }
  })

  it('emits zero phantom echo replies for main-to-renderer broadcasts without sync correlation', async () => {
    const received: unknown[] = []
    type BroadcastChannelEvent = {
      data?: unknown
      reply?: (code: number, data: unknown) => void
    }
    const disposeSync = touchChannel.regChannel('renderer:broadcast-only', (rawEvent) => {
      const event = rawEvent as BroadcastChannelEvent
      received.push(event.data)
      // Even an explicit reply() call must be a no-op when there is no sync correlation.
      event.reply?.(200, { phantom: true })
      return { ignoredReturn: true }
    })
    const disposeAsync = touchChannel.regChannel('renderer:broadcast-only', async (rawEvent) => {
      const event = rawEvent as BroadcastChannelEvent
      received.push({ async: event.data })
      return { ignoredAsync: true }
    })

    try {
      const mainListener = mocks.ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)
      expect(mainListener).toBeTypeOf('function')
      mainListener?.(
        {},
        {
          code: 200,
          name: 'renderer:broadcast-only',
          data: { revision: 9 },
          header: { status: 'request', type: 'main' }
        }
      )

      await Promise.resolve()
      await Promise.resolve()
      expect(received).toEqual([{ revision: 9 }, { async: { revision: 9 } }])
      expect(mocks.ipcSend).not.toHaveBeenCalled()
    } finally {
      disposeSync()
      disposeAsync()
    }
  })

  it('gates eager Error stack capture behind TUFF_IPC_CAPTURE_STACKS', async () => {
    const prevEnv = process.env.TUFF_IPC_CAPTURE_STACKS
    const g = globalThis as { __TUFF_IPC_CAPTURE_STACKS__?: boolean }
    const prevGlobal = g.__TUFF_IPC_CAPTURE_STACKS__
    delete process.env.TUFF_IPC_CAPTURE_STACKS
    delete g.__TUFF_IPC_CAPTURE_STACKS__

    let monoNow = 30_000
    let wallNow = 1_700_000_040_000
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
    vi.spyOn(Date, 'now').mockImplementation(() => wallNow)

    try {
      const first = touchChannel.send('clipboard:get-history', { page: 1 })
      monoNow += 2_500
      wallNow += 2_500
      emitMainReplyForLastSend({ items: [] })
      await first

      expect(mocks.reportPerfToMain).toHaveBeenCalledTimes(1)
      expect(mocks.reportPerfToMain.mock.calls[0]?.[0]?.stack).toBeUndefined()

      mocks.reportPerfToMain.mockClear()
      process.env.TUFF_IPC_CAPTURE_STACKS = '1'

      const second = touchChannel.send('clipboard:get-history', { page: 2 })
      monoNow += 2_500
      wallNow += 2_500
      emitMainReplyForLastSend({ items: [] })
      await second

      expect(mocks.reportPerfToMain).toHaveBeenCalledTimes(1)
      expect(typeof mocks.reportPerfToMain.mock.calls[0]?.[0]?.stack).toBe('string')
      expect(mocks.reportPerfToMain.mock.calls[0]?.[0]?.stack).toContain('Error')
    } finally {
      if (prevEnv === undefined) {
        delete process.env.TUFF_IPC_CAPTURE_STACKS
      } else {
        process.env.TUFF_IPC_CAPTURE_STACKS = prevEnv
      }
      if (prevGlobal === undefined) {
        delete g.__TUFF_IPC_CAPTURE_STACKS__
      } else {
        g.__TUFF_IPC_CAPTURE_STACKS__ = prevGlobal
      }
    }
  })
})
