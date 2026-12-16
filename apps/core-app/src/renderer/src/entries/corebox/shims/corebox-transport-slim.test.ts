// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CoreBoxSlimChannel,
  CoreBoxSlimTransport,
  type SlimIpcRenderer
} from './corebox-transport-slim'

interface SentEnvelope {
  name: string
  code?: number
  data?: unknown
  sync?: { id: string; timeout: number; timeStamp: number }
  header: { status: 'request' | 'reply'; type: 'main' | 'plugin'; noReply?: boolean }
}

// eslint-disable-next-line no-restricted-syntax
const TEST_RAW_CHANNEL = '@main-process-message'

function createFakeIpc() {
  const listeners = new Map<string, Set<(event: unknown, arg: SentEnvelope) => void>>()
  const sent: SentEnvelope[] = []

  const ipc: SlimIpcRenderer = {
    on: vi.fn((channel, listener) => {
      const set = listeners.get(channel) ?? new Set()
      set.add(listener as (event: unknown, arg: SentEnvelope) => void)
      listeners.set(channel, set)
    }),
    removeListener: vi.fn((channel, listener) => {
      listeners.get(channel)?.delete(listener as (event: unknown, arg: SentEnvelope) => void)
    }),
    send: vi.fn((_channel, payload) => {
      sent.push(payload as SentEnvelope)
    }),
    sendSync: vi.fn(() => ({ data: 'sync-ok' }))
  }

  const emitFromMain = (msg: SentEnvelope) => {
    for (const fn of [...(listeners.get(TEST_RAW_CHANNEL) ?? [])]) {
      fn({}, msg)
    }
  }

  return {
    ipc,
    sent,
    listeners,
    emitFromMain,
    listenerCount: () => listeners.get(TEST_RAW_CHANNEL)?.size ?? 0
  }
}

describe('CoreBoxSlimTransport', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('quiesces on destroy(): removes IPC listener, cancels pending timers/requests, and blocks subsequent sends/streams', async () => {
    vi.useFakeTimers()
    const fake = createFakeIpc()
    const channel = new CoreBoxSlimChannel(() => fake.ipc)
    const transport = new CoreBoxSlimTransport(channel)

    const received: unknown[] = []
    transport.on('test:push', (payload) => {
      received.push(payload)
    })
    expect(fake.listenerCount()).toBe(1)

    const pendingPromise = transport.send('test:pending', { value: 1 }, { timeout: 60_000 })
    expect(fake.sent).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    transport.destroy()

    await expect(pendingPromise).rejects.toThrow('Channel destroyed')
    expect(vi.getTimerCount()).toBe(0)
    expect(fake.ipc.removeListener).toHaveBeenCalledOnce()
    expect(fake.listenerCount()).toBe(0)

    const sentBeforePostDestroy = fake.sent.length
    await expect(transport.send('test:after-destroy')).rejects.toThrow('destroyed')
    await expect(transport.stream('test:stream', {}, { onData: vi.fn() })).rejects.toThrow(
      'destroyed'
    )
    expect(transport.sendSync('test:sync')).toBeUndefined()
    expect(fake.sent.length).toBe(sentBeforePostDestroy)

    // Pushing after destroy does not invoke previously registered handlers
    fake.emitFromMain({
      name: 'test:push',
      data: { ok: true },
      header: { status: 'request', type: 'main' }
    })
    expect(received).toEqual([])
  })

  it('preserves string reply.data and structured error codes on rejected send() calls', async () => {
    const fake = createFakeIpc()
    const channel = new CoreBoxSlimChannel(() => fake.ipc)
    const transport = new CoreBoxSlimTransport(channel)

    // 1. String error payload (e.g. "No handler registered" from channel-core.ts)
    const missingHandlerPromise = transport.send('opener:resolve', { extension: 'md' })
    const req1 = fake.sent.at(-1)!
    fake.emitFromMain({
      name: req1.name,
      code: 100,
      data: 'No handler registered for opener:resolve',
      sync: req1.sync,
      header: { status: 'reply', type: 'main' }
    })
    await expect(missingHandlerPromise).rejects.toThrow('No handler registered for opener:resolve')

    // 2. Structured error object preserving replyData.code
    const navUnsupportedPromise = transport.send('file-index:open-with', { path: '/tmp/a.ts' })
    const req2 = fake.sent.at(-1)!
    fake.emitFromMain({
      name: req2.name,
      code: 100,
      data: {
        message: 'Line navigation unsupported',
        code: 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED'
      },
      sync: req2.sync,
      header: { status: 'reply', type: 'main' }
    })
    await expect(navUnsupportedPromise).rejects.toMatchObject({
      message: 'Line navigation unsupported',
      code: 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED'
    })

    // 3. String uppercase error code preserves code property
    const permPromise = transport.send('plugin:action')
    const req3 = fake.sent.at(-1)!
    fake.emitFromMain({
      name: req3.name,
      code: 100,
      data: 'PLUGIN_ENTITY_PERMISSION_REQUIRED',
      sync: req3.sync,
      header: { status: 'reply', type: 'main' }
    })
    await expect(permPromise).rejects.toMatchObject({
      message: 'PLUGIN_ENTITY_PERMISSION_REQUIRED',
      code: 'PLUGIN_ENTITY_PERMISSION_REQUIRED'
    })

    transport.destroy()
  })

  it('supports stream.stop(), detects data-channel errors without leaking, preserves uppercase error codes, and throws AbortError on in-flight start abort', async () => {
    const fake = createFakeIpc()
    const channel = new CoreBoxSlimChannel(() => fake.ipc)
    const transport = new CoreBoxSlimTransport(channel)

    // 1. stop() sends :stream:stop and keeps listening until :stream:end
    const chunks: string[] = []
    const onEnd = vi.fn()
    const startPromise = transport.stream<Record<string, unknown>, string>(
      'search:session',
      { query: 'abc' },
      {
        onData: (chunk) => chunks.push(chunk),
        onEnd
      }
    )
    const startReq = fake.sent.at(-1)!
    const streamId = (startReq.data as { streamId: string }).streamId
    fake.emitFromMain({
      name: startReq.name,
      code: 200,
      data: { ok: true },
      sync: startReq.sync,
      header: { status: 'reply', type: 'main' }
    })
    const controller = await startPromise
    expect(typeof controller.stop).toBe('function')
    controller.stop?.()
    expect(fake.sent.at(-1)?.name).toBe('search:session:stream:stop')

    fake.emitFromMain({
      name: `search:session:stream:data:${streamId}`,
      data: { chunk: 'final-chunk' },
      header: { status: 'request', type: 'main' }
    })
    fake.emitFromMain({
      name: `search:session:stream:end:${streamId}`,
      data: undefined,
      header: { status: 'request', type: 'main' }
    })
    expect(chunks).toEqual(['final-chunk'])
    expect(onEnd).toHaveBeenCalledOnce()

    // 2. Data-channel { error, code } payload triggers onError, never onData, and cleans up
    const dataErrOnData = vi.fn()
    const dataErrOnError = vi.fn()
    const s2Promise = transport.stream(
      'ai:chat',
      {},
      { onData: dataErrOnData, onError: dataErrOnError }
    )
    const req2 = fake.sent.at(-1)!
    const sid2 = (req2.data as { streamId: string }).streamId
    fake.emitFromMain({
      name: req2.name,
      code: 200,
      data: { ok: true },
      sync: req2.sync,
      header: { status: 'reply', type: 'main' }
    })
    await s2Promise
    fake.emitFromMain({
      name: `ai:chat:stream:data:${sid2}`,
      data: { error: 'Rate limited', code: 'RATE_LIMIT_EXCEEDED' },
      header: { status: 'request', type: 'main' }
    })
    expect(dataErrOnData).not.toHaveBeenCalled()
    expect(dataErrOnError).toHaveBeenCalledOnce()
    expect(dataErrOnError.mock.calls[0]?.[0]).toMatchObject({
      message: 'Rate limited',
      code: 'RATE_LIMIT_EXCEEDED'
    })
    // Cleaned up: subsequent chunk is ignored
    fake.emitFromMain({
      name: `ai:chat:stream:data:${sid2}`,
      data: { chunk: 'late' },
      header: { status: 'request', type: 'main' }
    })
    expect(dataErrOnData).not.toHaveBeenCalled()

    // 3. Dedicated :stream:error preserves uppercase errObj.code
    const errOnError = vi.fn()
    const s3Promise = transport.stream('ai:chat', {}, { onData: vi.fn(), onError: errOnError })
    const req3 = fake.sent.at(-1)!
    const sid3 = (req3.data as { streamId: string }).streamId
    fake.emitFromMain({
      name: req3.name,
      code: 200,
      data: { ok: true },
      sync: req3.sync,
      header: { status: 'reply', type: 'main' }
    })
    await s3Promise
    fake.emitFromMain({
      name: `ai:chat:stream:error:${sid3}`,
      data: { error: 'Upstream closed', code: 'UPSTREAM_CLOSED' },
      header: { status: 'request', type: 'main' }
    })
    expect(errOnError).toHaveBeenCalledOnce()
    expect(errOnError.mock.calls[0]?.[0]).toMatchObject({
      message: 'Upstream closed',
      code: 'UPSTREAM_CLOSED'
    })

    // 4. Aborting signal while :stream:start is still in flight throws AbortError
    const ac = new AbortController()
    const s4Promise = transport.stream('ai:chat', {}, { onData: vi.fn(), signal: ac.signal })
    ac.abort()
    await expect(s4Promise).rejects.toMatchObject({ name: 'AbortError' })

    transport.destroy()
  })

  it('still sends the sync ack reply when app:lifecycle:before-quit destroys the transport in finally', async () => {
    const fake = createFakeIpc()
    const channel = new CoreBoxSlimChannel(() => fake.ipc)
    const transport = new CoreBoxSlimTransport(channel)

    transport.on('app:lifecycle:before-quit', async () => {
      try {
        await transport.flush()
      } finally {
        transport.destroy()
      }
    })

    fake.emitFromMain({
      name: 'app:lifecycle:before-quit',
      data: undefined,
      sync: { id: 'quit-ack-1', timeout: 1500, timeStamp: Date.now() },
      header: { status: 'request', type: 'main' }
    })

    // Allow the async before-quit handler + reply microtask to settle.
    await Promise.resolve()
    await Promise.resolve()

    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]).toMatchObject({
      name: 'app:lifecycle:before-quit',
      code: 200,
      header: { status: 'reply', type: 'main' },
      sync: { id: 'quit-ack-1', timeout: 1500 }
    })

    // Transport remains permanently quiesced after sending its final ack.
    await expect(transport.send('storage:app:save')).rejects.toThrow('destroyed')
    expect(fake.listenerCount()).toBe(0)
  })
})
