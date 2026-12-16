import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HandlerContext,
  PluginActivationIdentity,
  StreamContext,
} from '../../transport/main'
import { defineRawEvent } from '../../transport/event/builder'
import {
  AppEvents,
  ClipboardEvents,
  CoreBoxEvents,
  PluginEvents,
  StorageEvents,
  TerminalEvents,
  TransportEvents,
} from '../../transport/events'
import { installTransportPortHandoff } from '../../transport/port-handoff'
import { createPluginSdk } from '../../transport/sdk/domains/plugin'
import {
  APP_STARTUP_EVENT,
  PLUGIN_BEFORE_CLOSE_EVENT,
  TRANSPORT_BATCH_DISPATCH_EVENT,
  TRANSPORT_MUX_CHANNEL,
  TRANSPORT_PORT_CONFIRM_EVENT,
  UNIFIED_RPC_INVOKE_CHANNEL,
} from '../../transport/sdk/constants'
import {
  collectTransferableBuffers,
  markTransferable,
  MUX_FRAME_VERSION,
} from '../../transport/sdk/mux-protocol'
import { TuffMainTransport } from '../../transport/sdk/main-transport'
import { TuffRendererTransport } from '../../transport/sdk/renderer-transport'

const {
  ipcHandle,
  browserWindowMap,
  browserWindowMock,
  RealMessageChannelMain,
  observedServerPortFrames,
} = vi.hoisted(() => {
  const browserWindowMap = new Map<number, { id: number; webContents: any; isDestroyed: () => boolean }>()
  const observedServerPortFrames: unknown[] = []

  class ElectronPortMainAdapter {
    private readonly port: MessagePort
    private readonly closeListeners = new Set<() => void>()

    constructor(port: MessagePort) {
      this.port = port
    }

    on(event: string, listener: (...args: any[]) => void): this {
      if (event === 'message') {
        this.port.addEventListener('message', (msgEvent) => {
          observedServerPortFrames.push(msgEvent.data)
          listener({ data: msgEvent.data })
        })
      }
      else if (event === 'close') {
        this.closeListeners.add(() => listener())
        this.port.addEventListener('close', () => listener())
      }
      return this
    }

    start(): void {
      this.port.start()
    }

    close(): void {
      this.port.close()
      for (const listener of [...this.closeListeners]) {
        listener()
      }
    }

    postMessage(message: unknown, transfer?: Transferable[]): void {
      if (transfer && transfer.length > 0) {
        this.port.postMessage(message, transfer)
      }
      else {
        this.port.postMessage(message)
      }
    }
  }

  class RealMessageChannelMain {
    readonly port1: MessagePort
    readonly port2: ElectronPortMainAdapter

    constructor() {
      const channel = new MessageChannel()
      this.port1 = channel.port1
      this.port2 = new ElectronPortMainAdapter(channel.port2)
    }
  }

  const browserWindowMock = {
    fromId: vi.fn((id: number) => browserWindowMap.get(id) ?? null),
    getFocusedWindow: vi.fn(() => null),
    getAllWindows: vi.fn(() => [...browserWindowMap.values()]),
  }

  return {
    ipcHandle: vi.fn(),
    browserWindowMap,
    browserWindowMock,
    RealMessageChannelMain,
    observedServerPortFrames,
  }
})

vi.mock('electron', () => ({
  ipcMain: { handle: ipcHandle },
  MessageChannelMain: RealMessageChannelMain,
  BrowserWindow: browserWindowMock,
}))

let currentChannel: any

vi.mock('../../renderer/hooks/use-channel', () => ({
  useChannel: () => currentChannel,
}))

function createEndToEndHarness(options?: {
  senderId?: number
  pluginActivation?: PluginActivationIdentity
}) {
  const senderId = options?.senderId ?? 201
  let currentActivation = options?.pluginActivation
  const mainHandlers = new Map<string, (data: any) => unknown>()
  const rendererChannelListeners = new Map<string, Set<(data: any) => void>>()
  const invalidationListeners = new Set<(identity: Readonly<PluginActivationIdentity>) => void>()
  const portConfirmListeners = new Set<(payload: any, port: MessagePort) => void>()
  const channelSendLog: string[] = []
  let destroyed = false
  const destroyListeners = new Set<() => void>()

  const senderWebContents = {
    id: senderId,
    isDestroyed: () => destroyed,
    send: vi.fn((eventName: string, data: any) => {
      const listeners = rendererChannelListeners.get(eventName)
      if (!listeners) return
      for (const listener of [...listeners]) {
        listener(data)
      }
    }),
    postMessage: vi.fn((channel: string, payload: any, ports: MessagePort[]) => {
      if (channel === TRANSPORT_PORT_CONFIRM_EVENT && ports[0]) {
        for (const listener of [...portConfirmListeners]) {
          listener(payload, ports[0])
        }
      }
    }),
    once: vi.fn((event: string, listener: () => void) => {
      if (event === 'destroyed') {
        destroyListeners.add(listener)
      }
    }),
    removeListener: vi.fn((event: string, listener: () => void) => {
      if (event === 'destroyed') {
        destroyListeners.delete(listener)
      }
    }),
  }

  browserWindowMap.set(senderId, {
    id: senderId,
    webContents: senderWebContents,
    isDestroyed: () => destroyed,
  })

  const mainChannelBridge = {
    regChannel: vi.fn((type: string, eventName: string, handler: (data: any) => unknown) => {
      const key = `${type}:${eventName}`
      mainHandlers.set(key, handler)
      return () => mainHandlers.delete(key)
    }),
    sendTo: vi.fn(),
    sendPlugin: vi.fn(),
    broadcast: vi.fn(),
    broadcastTo: vi.fn((win: { webContents: typeof senderWebContents }, _type: string, eventName: string, payload: unknown) => {
      win.webContents.send(eventName, { data: payload, header: { status: 'request' } })
    }),
    broadcastPlugin: vi.fn(),
  }

  const keyManager = {
    requestKey: vi.fn(),
    revokeKey: vi.fn(),
    resolveKey: vi.fn((key: string) =>
      currentActivation?.key === key ? currentActivation.name : undefined,
    ),
    isValidKey: vi.fn((key: string) => currentActivation?.key === key),
    resolveIdentity: vi.fn((key: string) =>
      currentActivation?.key === key ? currentActivation : undefined,
    ),
    resolveCurrentIdentity: vi.fn((name: string) =>
      currentActivation?.name === name ? currentActivation : undefined,
    ),
    resolveSenderIdentity: vi.fn((wc: unknown) =>
      wc === senderWebContents ? currentActivation : undefined,
    ),
    watchIdentityInvalidated: vi.fn((listener: (identity: Readonly<PluginActivationIdentity>) => void) => {
      invalidationListeners.add(listener)
      return () => invalidationListeners.delete(listener)
    }),
  }

  const mainTransport = new TuffMainTransport(mainChannelBridge as never, keyManager)

  const channelType = currentActivation ? 'plugin' : 'main'
  currentChannel = {
    send: vi.fn(async (eventName: string, payload?: unknown) => {
      channelSendLog.push(eventName)
      const handler = mainHandlers.get(`${channelType}:${eventName}`)
      if (!handler) {
        return undefined
      }
      return await handler({
        data: payload,
        ...(currentActivation
          ? {
              plugin: currentActivation.name,
              pluginIdentity: { ...currentActivation },
            }
          : {}),
        header: {
          event: { sender: senderWebContents, senderFrame: null },
          ...(currentActivation ? { uniqueKey: currentActivation.key } : {}),
        },
      })
    }),
    regChannel: vi.fn((eventName: string, callback: (data: any) => void) => {
      let set = rendererChannelListeners.get(eventName)
      if (!set) {
        set = new Set()
        rendererChannelListeners.set(eventName, set)
      }
      set.add(callback)
      return () => set?.delete(callback)
    }),
  }

  // Simulate Electron preload's real `installTransportPortHandoff` on `window` + `ipcRenderer`.
  const prevWindow = (globalThis as any).window
  const prevElectron = (globalThis as any).electron
  const windowListeners = new Map<string, Set<(event: any) => void>>()
  const ipcRendererListeners = new Map<string, Set<(event: any, payload: any) => void>>()
  const fakeWindow = {
    location: { origin: 'app://tuff', protocol: 'app:' },
    addEventListener: (type: string, listener: (event: any) => void) => {
      let set = windowListeners.get(type)
      if (!set) {
        set = new Set()
        windowListeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener: (type: string, listener: (event: any) => void) => {
      windowListeners.get(type)?.delete(listener)
    },
    postMessage: (message: unknown, _targetOrigin: string, transfer?: Transferable[]) => {
      const listeners = windowListeners.get('message')
      if (!listeners) return
      for (const listener of [...listeners]) {
        listener({
          source: fakeWindow,
          origin: 'app://tuff',
          data: message,
          ports: (transfer ?? []) as MessagePort[],
        })
      }
    },
  }
  const fakeIpcRenderer = {
    on: (channel: string, listener: (event: any, payload: any) => void) => {
      let set = ipcRendererListeners.get(channel)
      if (!set) {
        set = new Set()
        ipcRendererListeners.set(channel, set)
      }
      set.add(listener)
    },
    removeListener: (channel: string, listener: (event: any, payload: any) => void) => {
      ipcRendererListeners.get(channel)?.delete(listener)
    },
  }

  const uninstallHandoff = installTransportPortHandoff(fakeIpcRenderer, fakeWindow as any)

  portConfirmListeners.add((payload, port) => {
    const listeners = ipcRendererListeners.get(TRANSPORT_PORT_CONFIRM_EVENT)
    if (!listeners) return
    for (const listener of [...listeners]) {
      listener({ ports: [port] }, payload)
    }
  })

  ;(globalThis as any).window = fakeWindow
  ;(globalThis as any).electron = { ipcRenderer: fakeIpcRenderer }

  const rendererTransport = new TuffRendererTransport()

  const cleanup = () => {
    rendererTransport.destroy()
    uninstallHandoff()
    browserWindowMap.delete(senderId)
    if (prevWindow === undefined) {
      delete (globalThis as any).window
    }
    else {
      ;(globalThis as any).window = prevWindow
    }
    if (prevElectron === undefined) {
      delete (globalThis as any).electron
    }
    else {
      ;(globalThis as any).electron = prevElectron
    }
  }

  const revokePlugin = () => {
    const prev = currentActivation
    currentActivation = undefined
    if (prev) {
      for (const listener of [...invalidationListeners]) {
        listener(prev)
      }
    }
  }

  const destroySender = () => {
    destroyed = true
    for (const listener of [...destroyListeners]) {
      listener()
    }
  }

  return {
    senderId,
    senderWebContents,
    mainTransport,
    rendererTransport,
    mainChannelBridge,
    channelSendLog,
    revokePlugin,
    destroySender,
    cleanup,
  }
}

describe('Wave-1 Transport Contracts, Multiplexed MessagePort & Wire Batching', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    observedServerPortFrames.length = 0
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
  })

  it('keeps zero-dep wire constants in exact parity with event definitions', () => {
    expect(TRANSPORT_PORT_CONFIRM_EVENT).toBe(TransportEvents.port.confirm.toEventName())
    expect(TRANSPORT_BATCH_DISPATCH_EVENT).toBe(TransportEvents.batch.dispatch.toEventName())
    expect(APP_STARTUP_EVENT).toBe(AppEvents.system.startup.toEventName())
    expect(PLUGIN_BEFORE_CLOSE_EVENT).toBe(PluginEvents.lifecycleSignal.beforeClose.toEventName())
    expect(TRANSPORT_MUX_CHANNEL).toBe('transport:mux:v1')
    expect(UNIFIED_RPC_INVOKE_CHANNEL).toBe('@tuff-rpc-invoke')
  })

  it('defines CoreBoxEvents.ui.summon and PluginEvents.api.getReadme + PluginSdk.getReadme', async () => {
    expect(CoreBoxEvents.ui.summon.toEventName()).toBe('core-box:ui:summon')
    expect(PluginEvents.api.getReadme.toEventName()).toBe('plugin:api:get-readme')

    const send = vi.fn(async (_event: unknown, payload: unknown) => ({
      name: (payload as { name: string }).name,
      readme: '# Demo Plugin',
    }))
    const sdk = createPluginSdk({ send, on: vi.fn(() => () => {}) } as never)
    const response = await sdk.getReadme({ name: 'demo-plugin' })
    expect(send).toHaveBeenCalledWith(PluginEvents.api.getReadme, { name: 'demo-plugin' })
    expect(response).toEqual({ name: 'demo-plugin', readme: '# Demo Plugin' })
  })

  it('collects safe Transferable ArrayBuffers without ever detaching Node Buffers or sub-views', () => {
    const bigStandalone = new ArrayBuffer(8192)
    const smallStandalone = new ArrayBuffer(64)
    const markedSmall = markTransferable(new ArrayBuffer(32))
    const nodeBuf = Buffer.alloc(8192, 0xAB)
    const parent = new ArrayBuffer(8192)
    const subView = new Uint8Array(parent, 16, 4096)

    const transferables = collectTransferableBuffers({
      bigStandalone,
      smallStandalone,
      markedSmall,
      nodeBuf,
      subView,
    })

    expect(transferables).toContain(bigStandalone)
    expect(transferables).toContain(markedSmall)
    expect(transferables).not.toContain(smallStandalone)
    expect(transferables).not.toContain(nodeBuf.buffer)
    expect(transferables).not.toContain(parent)
  })

  it('multiplexes unary RPC (with numeric cid interning), fireAndForget, zero-copy ArrayBuffer transfer, and wire BatchFrame over 1 persistent MessagePort', async () => {
    const harness = createEndToEndHarness({ senderId: 211 })
    cleanups.push(harness.cleanup)

    const echoEvent = defineRawEvent<{ msg: string; bin?: ArrayBuffer }, { echo: string; bytes: number }>('test:mux:echo')
    const notifyEvent = defineRawEvent<{ ping: number }, void>('test:mux:notify')
    const queueBatchEvent = defineRawEvent<{ seq: number }, string>('test:mux:batch:queue', {
      batch: { enabled: true, windowMs: 1, maxSize: 20 },
    })
    const dedupeBatchEvent = defineRawEvent<{ seq: number }, string>('test:mux:batch:dedupe', {
      batch: { enabled: true, windowMs: 1, maxSize: 20, mergeStrategy: 'dedupe' },
    })

    const receivedNotifies: number[] = []
    const queueStarted: number[] = []
    const queueFinished: number[] = []
    const dedupeFinished: number[] = []

    const disposes = [
      harness.mainTransport.on(echoEvent, (payload) => ({
        echo: payload.msg,
        bytes: payload.bin ? new Uint8Array(payload.bin)[0] + payload.bin.byteLength : 0,
      })),
      harness.mainTransport.on(notifyEvent, (payload) => {
        receivedNotifies.push(payload.ping)
      }),
      harness.mainTransport.on(queueBatchEvent, async (payload) => {
        queueStarted.push(payload.seq)
        await new Promise(resolve => setTimeout(resolve, (6 - payload.seq) * 4))
        queueFinished.push(payload.seq)
        return `q-${payload.seq}`
      }),
      harness.mainTransport.on(dedupeBatchEvent, async (payload) => {
        await new Promise(resolve => setTimeout(resolve, (6 - payload.seq) * 4))
        dedupeFinished.push(payload.seq)
        return `d-${payload.seq}`
      }),
    ]
    cleanups.push(() => disposes.forEach(d => d()))

    // Connect persistent multiplexed MessagePort once
    const connected = await harness.rendererTransport.connectMuxPort()
    expect(connected).toBe(true)

    const channelCallsBefore = harness.channelSendLog.length

    // 1. Unary RPC + numeric cid interning + zero-copy ArrayBuffer transfer
    const payloadBuf = new ArrayBuffer(8192)
    new Uint8Array(payloadBuf)[0] = 42

    const r1 = await harness.rendererTransport.send(echoEvent, { msg: 'first', bin: payloadBuf })
    const r2 = await harness.rendererTransport.send(echoEvent, { msg: 'second' })

    expect(r1).toEqual({ echo: 'first', bytes: 8192 + 42 })
    expect(r2).toEqual({ echo: 'second', bytes: 0 })
    // Standalone >=4 KiB ArrayBuffer was transferred zero-copy (detached in sender!)
    expect(payloadBuf.byteLength).toBe(0)
    // Zero legacy TouchChannel IPC calls after mux port connected
    expect(harness.channelSendLog.length).toBe(channelCallsBefore)

    // Verify numeric cid interning on wire frames
    const reqFrames = observedServerPortFrames.filter((f: any) => f?.t === 'req') as Array<{ cid: number; ch?: string }>
    expect(reqFrames).toHaveLength(2)
    expect(reqFrames[0].ch).toBe('test:mux:echo')
    expect(reqFrames[1].cid).toBe(reqFrames[0].cid)
    expect(reqFrames[1].ch).toBeUndefined()

    // 2. Fire-and-forget notify over mux port
    await harness.rendererTransport.send(notifyEvent, { ping: 77 }, { fireAndForget: true })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(receivedNotifies).toEqual([77])

    // 3. Wire-level BatchFrame (`queue` -> 1 frame, strictly sequential; `dedupe` -> 1 frame, concurrent)
    const framesBeforeBatch = observedServerPortFrames.length
    const queueResults = await Promise.all([1, 2, 3, 4].map(seq => harness.rendererTransport.send(queueBatchEvent, { seq })))
    expect(queueResults).toEqual(['q-1', 'q-2', 'q-3', 'q-4'])
    expect(queueStarted).toEqual([1, 2, 3, 4])
    expect(queueFinished).toEqual([1, 2, 3, 4])

    const batchFramesAfterQueue = observedServerPortFrames
      .slice(framesBeforeBatch)
      .filter((f: any) => f?.t === 'batch-req')
    expect(batchFramesAfterQueue).toHaveLength(1)

    const framesBeforeDedupe = observedServerPortFrames.length
    const dedupeResults = await Promise.all([1, 2, 3, 4].map(seq => harness.rendererTransport.send(dedupeBatchEvent, { seq })))
    expect(dedupeResults).toEqual(['d-1', 'd-2', 'd-3', 'd-4'])
    expect(dedupeFinished).toEqual([4, 3, 2, 1])

    const batchFramesAfterDedupe = observedServerPortFrames
      .slice(framesBeforeDedupe)
      .filter((f: any) => f?.t === 'batch-req')
    expect(batchFramesAfterDedupe).toHaveLength(1)

    // Still ZERO channel IPC calls for all RPCs, notifications, and batches!
    expect(harness.channelSendLog.length).toBe(channelCallsBefore)
  })

  it('multiplexes core-box:search:session and AI streams over the persistent mux port with zero per-stream openPort handshakes', async () => {
    const harness = createEndToEndHarness({ senderId: 212 })
    cleanups.push(harness.cleanup)

    const searchEvent = defineRawEvent<{ query: string }, AsyncIterable<{ hit: string }>>('core-box:search:session')
    const aiStreamEvent = defineRawEvent<{ prompt: string }, AsyncIterable<{ delta: string }>>('ai:chat:stream')

    const disposeSearch = harness.mainTransport.onStream(searchEvent, (payload, context: StreamContext<{ hit: string }>) => {
      context.emit({ hit: `${payload.query}-1` })
      context.emit({ hit: `${payload.query}-2` })
      context.end()
    })

    const disposeAi = harness.mainTransport.onStream(aiStreamEvent, (_payload, context) => {
      context.emit({ delta: 'hello ' })
      context.emit({ delta: 'world' })
      context.end()
    })

    cleanups.push(disposeSearch, disposeAi)

    expect(await harness.rendererTransport.connectMuxPort()).toBe(true)
    const upgradeCountAfterConnect = harness.channelSendLog.filter(
      e => e === TransportEvents.port.upgrade.toEventName(),
    ).length
    expect(upgradeCountAfterConnect).toBe(1)

    // Run both streams concurrently over the single already-warmed mux port
    const searchHits: string[] = []
    const aiDeltas: string[] = []

    const searchDone = new Promise<void>((resolve, reject) => {
      void harness.rendererTransport.stream(searchEvent, { query: 'tuff' }, {
        onData: chunk => searchHits.push(chunk.hit),
        onError: reject,
        onEnd: resolve,
      })
    })
    const aiDone = new Promise<void>((resolve, reject) => {
      void harness.rendererTransport.stream(aiStreamEvent, { prompt: 'hi' }, {
        onData: chunk => aiDeltas.push(chunk.delta),
        onError: reject,
        onEnd: resolve,
      })
    })

    await Promise.all([searchDone, aiDone])

    expect(searchHits).toEqual(['tuff-1', 'tuff-2'])
    expect(aiDeltas).toEqual(['hello ', 'world'])

    // Verify ZERO additional port.upgrade calls were issued for either stream!
    const upgradeCountAfterStreams = harness.channelSendLog.filter(
      e => e === TransportEvents.port.upgrade.toEventName(),
    ).length
    expect(upgradeCountAfterStreams).toBe(1)

    // Main -> renderer push (`broadcastToWindow` and `notifyTo`) delivers directly over mux port
    const pushReceived: unknown[] = []
    const disposePush = harness.rendererTransport.on(CoreBoxEvents.ui.summon, (payload) => {
      pushReceived.push(payload)
    })
    cleanups.push(disposePush)

    harness.mainTransport.broadcastToWindow(harness.senderId, CoreBoxEvents.ui.summon, {
      show: true,
      triggeredByShortcut: true,
      source: 'shortcut',
    })
    harness.mainTransport.notifyTo(harness.senderWebContents as any, TerminalEvents.session.exit, {
      id: 't1',
      exitCode: 0,
    })

    await new Promise(resolve => setTimeout(resolve, 20))
    expect(pushReceived).toEqual([{ show: true, triggeredByShortcut: true, source: 'shortcut' }])
    // Delivered over mux port — zero TouchChannel broadcastTo fallback!
    expect(harness.mainChannelBridge.broadcastTo).not.toHaveBeenCalled()
  })

  it('enforces plugin scope, default-deny isPluginFacingEvent, and immediate revocation on plugin mux ports', async () => {
    const pluginActivation: PluginActivationIdentity = {
      name: 'plugin-mux',
      pluginInstanceId: 'inst-mux-1',
      activationGeneration: 2,
      key: 'mux-secret-key',
    }
    const harness = createEndToEndHarness({
      senderId: 213,
      pluginActivation,
    })
    cleanups.push(harness.cleanup)

    const observedPluginContexts: Array<HandlerContext['plugin']> = []
    const forbiddenHandler = vi.fn(() => 'top-secret')

    const disposeAllowed = harness.mainTransport.on(PluginEvents.storage.getStats, (_payload, ctx) => {
      observedPluginContexts.push(ctx.plugin)
      return { totalSize: 123, fileCount: 1, dirCount: 0, maxSize: 1000, usagePercent: 12 } as any
    })
    const disposeForbidden = harness.mainTransport.on(StorageEvents.app.get, forbiddenHandler)
    cleanups.push(disposeAllowed, disposeForbidden)

    // Even if renderer requests 'window' scope, main forces 'plugin' scope for plugin senders!
    expect(await harness.rendererTransport.connectMuxPort({ scope: 'window' })).toBe(true)

    // Allowed plugin-facing event succeeds with authoritative `message-port` identity
    const stats = await harness.rendererTransport.send(PluginEvents.storage.getStats, { pluginName: 'plugin-mux' } as any)
    expect(stats).toMatchObject({ totalSize: 123 })
    expect(observedPluginContexts[0]?.identity).toMatchObject({
      authority: 'message-port',
      pluginName: 'plugin-mux',
      pluginInstanceId: 'inst-mux-1',
      activationGeneration: 2,
      senderId: 213,
    })

    // Non-plugin-facing event is rejected over mux port and handler never runs!
    await expect(
      harness.rendererTransport.send(StorageEvents.app.get, { key: 'secret' } as any),
    ).rejects.toThrow('not available to plugin senders')
    expect(forbiddenHandler).not.toHaveBeenCalled()

    // Revoking plugin identity immediately closes the server mux port!
    harness.revokePlugin()
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(harness.rendererTransport.isMuxPortActive).toBe(false)
  })

  it('collapses ipcMain.handle to a single @tuff-rpc-invoke endpoint and removes dynamic import("electron") in main-transport.ts', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../transport/sdk/main-transport.ts'),
      'utf8',
    )
    expect(source).not.toMatch(/await\s+import\s*\(\s*['"]electron['"]\s*\)/)

    const harness = createEndToEndHarness({ senderId: 214 })
    cleanups.push(harness.cleanup)

    const disposes: Array<() => void> = []
    for (let i = 0; i < 10; i += 1) {
      const ev = defineRawEvent<void, number>(`test:collapsed:event:${i}`)
      disposes.push(harness.mainTransport.on(ev, () => i))
    }
    cleanups.push(() => disposes.forEach(d => d()))

    // ipcMain.handle was ONLY ever called with `@tuff-rpc-invoke`, never per event!
    const registeredChannels = new Set(ipcHandle.mock.calls.map(([ch]) => ch))
    expect([...registeredChannels]).toEqual([UNIFIED_RPC_INVOKE_CHANNEL])
    expect(ipcHandle).toHaveBeenCalledTimes(1)
  })

  it('keeps active mux port alive when on(ClipboardEvents.change) or openPort() runs afterwards', async () => {
    const harness = createEndToEndHarness({ senderId: 215 })
    cleanups.push(harness.cleanup)

    const pingEvent = defineRawEvent<{ n: number }, number>('test:mux:stay-alive')
    const disposePing = harness.mainTransport.on(pingEvent, ({ n }) => n * 2)
    cleanups.push(disposePing)

    expect(await harness.rendererTransport.connectMuxPort()).toBe(true)
    expect(harness.rendererTransport.isMuxPortActive).toBe(true)

    // Subscribing to a port-backed event or calling openPort() calls ensurePortListener()
    const portBackedEvent = defineRawEvent<unknown, void>(ClipboardEvents.change.toEventName())
    const disposePortBacked = harness.rendererTransport.on(portBackedEvent, () => {})
    cleanups.push(disposePortBacked)

    const portHandle = await harness.rendererTransport.openPort({
      channel: ClipboardEvents.change.toEventName(),
    })
    expect(portHandle).not.toBeNull()
    cleanups.push(() => {
      void portHandle?.close('test_cleanup')
    })

    // Active mux port MUST remain alive and serve RPCs without falling back to TouchChannel
    expect(harness.rendererTransport.isMuxPortActive).toBe(true)
    const channelCallsBefore = harness.channelSendLog.length
    expect(await harness.rendererTransport.send(pingEvent, { n: 21 })).toBe(42)
    expect(harness.channelSendLog.length).toBe(channelCallsBefore)
  })

  it('handles malformed batch-req frames with non-array items without throwing', async () => {
    const harness = createEndToEndHarness({ senderId: 216 })
    cleanups.push(harness.cleanup)

    const echoEvent = defineRawEvent<{ v: number }, number>('test:mux:malformed-batch')
    const disposeEcho = harness.mainTransport.on(echoEvent, ({ v }) => v)
    cleanups.push(disposeEcho)

    // Exercise real mux port end-to-end by posting malformed non-array `items`
    expect(await harness.rendererTransport.connectMuxPort()).toBe(true)
    const rawPort = (harness.rendererTransport as any).muxClient.port as MessagePort
    const responses: any[] = []
    rawPort.addEventListener('message', (ev) => {
      if (ev.data?.t === 'batch-res' && ev.data?.id === 9999) {
        responses.push(ev.data)
      }
    })
    rawPort.postMessage({
      v: MUX_FRAME_VERSION,
      t: 'batch-req',
      id: 9999,
      cid: 1,
      ch: 'test:mux:malformed-batch',
      strat: 'queue',
      items: 'not-an-array',
    })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(responses).toEqual([
      {
        v: MUX_FRAME_VERSION,
        t: 'batch-res',
        id: 9999,
        results: [],
      },
    ])
  })

  it('closes the port and returns false when port.confirm rejects during connectMuxPort()', async () => {
    const harness = createEndToEndHarness({ senderId: 217 })
    cleanups.push(harness.cleanup)

    const fallbackEvent = defineRawEvent<{ v: string }, string>('test:mux:confirm-fail-fallback')
    const disposeFallback = harness.mainTransport.on(fallbackEvent, ({ v }) => `ok:${v}`)
    cleanups.push(disposeFallback)

    const originalSend = currentChannel.send
    currentChannel.send = vi.fn(async (eventName: string, payload?: unknown) => {
      if (eventName === TRANSPORT_PORT_CONFIRM_EVENT) {
        throw new Error('confirm failed on main')
      }
      return await originalSend(eventName, payload)
    })

    const connected = await harness.rendererTransport.connectMuxPort()
    expect(connected).toBe(false)
    expect(harness.rendererTransport.isMuxPortActive).toBe(false)

    // Subsequent send must fall back cleanly to channel instead of hanging on an unconfirmed port
    expect(await harness.rendererTransport.send(fallbackEvent, { v: 'works' })).toBe('ok:works')
  })

  it('clears pending batch timers and rejects queued batch resolvers on destroy()', async () => {
    const harness = createEndToEndHarness({ senderId: 218 })
    cleanups.push(harness.cleanup)

    const slowBatchEvent = defineRawEvent<{ seq: number }, string>('test:batch:destroy-cleanup', {
      batch: { enabled: true, windowMs: 5000, maxSize: 50 },
    })

    const p1 = harness.rendererTransport.send(slowBatchEvent, { seq: 1 })
    const p2 = harness.rendererTransport.send(slowBatchEvent, { seq: 2 })

    harness.rendererTransport.destroy()

    await expect(p1).rejects.toThrow('Renderer transport has been destroyed')
    await expect(p2).rejects.toThrow('Renderer transport has been destroyed')
  })
})
