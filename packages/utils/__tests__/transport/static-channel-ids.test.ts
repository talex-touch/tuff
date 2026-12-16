import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineRawEvent } from '../../transport/event/builder'
import {
  AppEvents,
  BoxItemEvents,
  ClipboardEvents,
  CoreBoxEvents,
  DivisionBoxEvents,
  DownloadEvents,
  MetaOverlayEvents,
  NativeEvents,
  NotificationEvents,
  PluginEvents,
  ScreenshotSessionEvents,
  StorageEvents,
  TerminalEvents,
  TransportEvents,
} from '../../transport/events'
import { installTransportPortHandoff } from '../../transport/port-handoff'
import { TRANSPORT_PORT_CONFIRM_EVENT } from '../../transport/sdk/constants'
import {
  intelligenceAgentEvents,
  intelligenceApiEvents,
  intelligenceContextEvents,
  intelligenceKnowledgeEvents,
  intelligenceOrchestratorEvents,
} from '../../transport/sdk/domains/intelligence'
import { voiceApiEvents } from '../../transport/sdk/domains/voice'
import { TuffMainTransport } from '../../transport/sdk/main-transport'
import { MuxChannelTable } from '../../transport/sdk/mux-protocol'
import { TuffRendererTransport } from '../../transport/sdk/renderer-transport'
import {
  DYNAMIC_CHANNEL_ID_START,
  getStaticChannelId,
  getStaticChannelName,
  isStaticChannelId,
  isStaticChannelName,
  STATIC_CHANNEL_COUNT,
  STATIC_CHANNEL_ID_MAX,
  STATIC_CHANNEL_ID_MIN,
  STATIC_CHANNEL_TABLE,
} from '../../transport/sdk/static-channel-ids'

const {
  ipcHandle,
  browserWindowMap,
  browserWindowMock,
  RealMessageChannelMain,
  observedClientToServerFrames,
  observedServerToClientFrames,
} = vi.hoisted(() => {
  const browserWindowMap = new Map<number, { id: number, webContents: any, isDestroyed: () => boolean }>()
  const observedClientToServerFrames: unknown[] = []
  const observedServerToClientFrames: unknown[] = []

  class ElectronPortMainAdapter {
    private readonly port: MessagePort
    private readonly closeListeners = new Set<() => void>()

    constructor(port: MessagePort) {
      this.port = port
    }

    on(event: string, listener: (...args: any[]) => void): this {
      if (event === 'message') {
        this.port.addEventListener('message', (msgEvent) => {
          observedClientToServerFrames.push(msgEvent.data)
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
      observedServerToClientFrames.push(message)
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
    observedClientToServerFrames,
    observedServerToClientFrames,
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

function createMuxWireHarness(senderId = 301) {
  const mainHandlers = new Map<string, (data: any) => unknown>()
  const rendererChannelListeners = new Map<string, Set<(data: any) => void>>()
  const portConfirmListeners = new Set<(payload: any, port: MessagePort) => void>()

  const senderWebContents = {
    id: senderId,
    isDestroyed: () => false,
    send: vi.fn(),
    postMessage: vi.fn((channel: string, payload: any, ports: MessagePort[]) => {
      if (channel === TRANSPORT_PORT_CONFIRM_EVENT && ports[0]) {
        for (const listener of [...portConfirmListeners]) {
          listener(payload, ports[0])
        }
      }
    }),
    once: vi.fn(),
    removeListener: vi.fn(),
  }

  browserWindowMap.set(senderId, {
    id: senderId,
    webContents: senderWebContents,
    isDestroyed: () => false,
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
    broadcastTo: vi.fn(),
    broadcastPlugin: vi.fn(),
  }

  const keyManager = {
    requestKey: vi.fn(),
    revokeKey: vi.fn(),
    resolveKey: vi.fn(() => undefined),
    isValidKey: vi.fn(() => false),
    resolveIdentity: vi.fn(() => undefined),
    resolveCurrentIdentity: vi.fn(() => undefined),
    resolveSenderIdentity: vi.fn(() => undefined),
    watchIdentityInvalidated: vi.fn(() => () => {}),
  }

  const mainTransport = new TuffMainTransport(mainChannelBridge as never, keyManager)

  currentChannel = {
    send: vi.fn(async (eventName: string, payload?: unknown) => {
      const handler = mainHandlers.get(`main:${eventName}`)
      if (!handler) return undefined
      return await handler({
        data: payload,
        header: { event: { sender: senderWebContents, senderFrame: null } },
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

  return {
    senderId,
    mainTransport,
    rendererTransport,
    cleanup: () => {
      rendererTransport.destroy()
      uninstallHandoff()
      browserWindowMap.delete(senderId)
      if (prevWindow === undefined) delete (globalThis as any).window
      else (globalThis as any).window = prevWindow
      if (prevElectron === undefined) delete (globalThis as any).electron
      else (globalThis as any).electron = prevElectron
    },
  }
}

describe('Static Pre-Compiled Numeric Channel ID Table (1..255) & Mux Protocol', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    observedClientToServerFrames.length = 0
    observedServerToClientFrames.length = 0
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
  })

  it('assigns unique deterministic IDs strictly within 1..255 and reserves 256+ for dynamic channels', () => {
    expect(STATIC_CHANNEL_ID_MIN).toBe(1)
    expect(STATIC_CHANNEL_ID_MAX).toBe(255)
    expect(DYNAMIC_CHANNEL_ID_START).toBe(256)
    expect(STATIC_CHANNEL_TABLE.length).toBeGreaterThan(150)
    expect(STATIC_CHANNEL_COUNT).toBe(STATIC_CHANNEL_TABLE.length)

    const seenIds = new Set<number>()
    const seenNames = new Set<string>()

    for (const [id, channel] of STATIC_CHANNEL_TABLE) {
      expect(Number.isInteger(id)).toBe(true)
      expect(id).toBeGreaterThanOrEqual(STATIC_CHANNEL_ID_MIN)
      expect(id).toBeLessThanOrEqual(STATIC_CHANNEL_ID_MAX)
      expect(seenIds.has(id)).toBe(false)
      expect(seenNames.has(channel)).toBe(false)
      expect(channel.trim()).toBe(channel)
      expect(channel.length).toBeGreaterThan(0)
      seenIds.add(id)
      seenNames.add(channel)

      // Bidirectional O(1) parity
      expect(getStaticChannelId(channel)).toBe(id)
      expect(getStaticChannelName(id)).toBe(channel)
      expect(isStaticChannelId(id)).toBe(true)
      expect(isStaticChannelName(channel)).toBe(true)
    }

    // Out-of-range / invalid IDs fail closed to undefined
    for (const badId of [0, -1, 256, 999, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(getStaticChannelName(badId)).toBeUndefined()
      expect(isStaticChannelId(badId)).toBe(false)
    }
    expect(getStaticChannelId('plugin:third-party:custom')).toBeUndefined()
    expect(isStaticChannelName('plugin:third-party:custom')).toBe(false)
  })

  it('maintains 100% parity between static table entries and canonical TuffEvent.toEventName() definitions', () => {
    const canonicalEvents = [
      // CoreBox hot path
      CoreBoxEvents.search.session,
      CoreBoxEvents.search.query,
      CoreBoxEvents.search.cancel,
      CoreBoxEvents.search.update,
      CoreBoxEvents.search.end,
      CoreBoxEvents.search.noResults,
      CoreBoxEvents.search.indexCommitted,
      CoreBoxEvents.ui.summon,
      CoreBoxEvents.ui.trigger,
      CoreBoxEvents.ui.show,
      CoreBoxEvents.ui.hide,
      CoreBoxEvents.ui.expand,
      CoreBoxEvents.layout.update,
      CoreBoxEvents.layout.setHeight,
      CoreBoxEvents.input.change,
      CoreBoxEvents.input.setQuery,
      CoreBoxEvents.item.execute,
      CoreBoxEvents.provider.getDetails,
      CoreBoxEvents.metaOverlay.panelState,
      // MetaOverlay & DivisionBox
      MetaOverlayEvents.ui.show,
      MetaOverlayEvents.ui.hide,
      MetaOverlayEvents.action.execute,
      DivisionBoxEvents.open,
      DivisionBoxEvents.close,
      DivisionBoxEvents.inputChange,
      // Clipboard
      ClipboardEvents.change,
      ClipboardEvents.getHistory,
      ClipboardEvents.getLatest,
      ClipboardEvents.apply,
      ClipboardEvents.write,
      // App / File Index / Storage
      AppEvents.fileIndex.progress,
      AppEvents.fileIndex.status,
      AppEvents.fileIndex.stats,
      AppEvents.system.startup,
      AppEvents.window.show,
      AppEvents.power.batteryStatus,
      StorageEvents.app.get,
      StorageEvents.app.set,
      StorageEvents.app.updated,
      // Intelligence & AI Streaming
      intelligenceApiEvents.stream,
      intelligenceApiEvents.invoke,
      intelligenceContextEvents.stream,
      intelligenceContextEvents.execute,
      intelligenceKnowledgeEvents.search,
      intelligenceOrchestratorEvents.execute,
      intelligenceAgentEvents.sessionStart,
      // Voice
      voiceApiEvents.asrStream,
      voiceApiEvents.dictate,
      voiceApiEvents.speak,
      voiceApiEvents.transcribeFile,
      // Screenshot & Native
      ScreenshotSessionEvents.lifecycle.start,
      ScreenshotSessionEvents.overlay.state,
      ScreenshotSessionEvents.overlay.command,
      NativeEvents.screenshot.capture,
      NativeEvents.fileIndex.query,
      NativeEvents.fileIndex.progress,
      NativeEvents.fileIndex.getStatus,
      // Plugin API
      PluginEvents.api.list,
      PluginEvents.api.get,
      PluginEvents.api.getReadme,
      PluginEvents.api.triggerFeature,
      PluginEvents.lifecycleSignal.beforeClose,
      PluginEvents.storage.getStats,
      PluginEvents.sqlite.query,
      // Terminal / BoxItem / Push / Transport
      TerminalEvents.session.write,
      TerminalEvents.session.data,
      TerminalEvents.session.exit,
      BoxItemEvents.crud.upsert,
      DownloadEvents.push.taskProgress,
      NotificationEvents.push.notify,
      TransportEvents.batch.dispatch,
      TransportEvents.port.confirm,
    ]

    for (const ev of canonicalEvents) {
      const name = ev.toEventName()
      const cid = getStaticChannelId(name)
      expect(cid, `Expected static channel ID for "${name}"`).toBeDefined()
      expect(cid!).toBeGreaterThanOrEqual(STATIC_CHANNEL_ID_MIN)
      expect(cid!).toBeLessThanOrEqual(STATIC_CHANNEL_ID_MAX)
      expect(getStaticChannelName(cid!)).toBe(name)
    }
  })

  it('encodes static channels with integer cid only from Frame 1, interns dynamic channels at 256+, and resists static-ID poisoning', () => {
    const encoder = new MuxChannelTable()
    const decoder = new MuxChannelTable()

    // Static built-in channel: Frame 1 carries ONLY cid (zero ch!)
    const staticEnc = encoder.encode('core-box:search:session')
    expect(staticEnc).toEqual({ cid: getStaticChannelId('core-box:search:session') })
    expect('ch' in staticEnc).toBe(false)
    expect(decoder.decode(staticEnc.cid, staticEnc.ch)).toBe('core-box:search:session')

    // Dynamic plugin channel: Frame 1 assigns cid=256 with ch, Frame 2 omits ch
    const dyn1 = encoder.encode('my-plugin:custom:action')
    expect(dyn1).toEqual({ cid: 256, ch: 'my-plugin:custom:action' })
    expect(decoder.decode(dyn1.cid, dyn1.ch)).toBe('my-plugin:custom:action')

    const dyn2 = encoder.encode('my-plugin:custom:action')
    expect(dyn2).toEqual({ cid: 256 })
    expect('ch' in dyn2).toBe(false)
    expect(decoder.decode(dyn2.cid, dyn2.ch)).toBe('my-plugin:custom:action')

    const dynOther = encoder.encode('my-plugin:custom:second')
    expect(dynOther).toEqual({ cid: 257, ch: 'my-plugin:custom:second' })

    // Spoofed `ch` paired with static `cid` must NOT poison the static table
    const summonId = getStaticChannelId('core-box:ui:summon')!
    expect(decoder.decode(summonId, 'spoofed:channel')).toBe('spoofed:channel')
    expect(decoder.decode(summonId, undefined)).toBe('core-box:ui:summon')

    // clear() resets dynamic interning to 256 while preserving static resolution
    encoder.clear()
    decoder.clear()
    expect(decoder.decode(256, undefined)).toBeNull()
    expect(encoder.encode('fresh:dynamic:channel')).toEqual({ cid: 256, ch: 'fresh:dynamic:channel' })
    expect(decoder.decode(summonId, undefined)).toBe('core-box:ui:summon')
  })

  it('transmits ZERO string channel names on Frame 1 over real multiplexed MessagePort for hot built-in channels while preserving dynamic 256+ channels', async () => {
    const harness = createMuxWireHarness(301)
    cleanups.push(harness.cleanup)

    const customPluginEvent = defineRawEvent<{ x: number }, number>('third-party-plugin:demo:double')

    const disposes = [
      harness.mainTransport.onStream(CoreBoxEvents.search.session, (_payload, ctx) => {
        ctx.emit({
          type: 'session',
          sessionId: 's1',
        })
        ctx.end()
      }),
      harness.mainTransport.on(PluginEvents.api.list, () => ({ plugins: [] }) as any),
      harness.mainTransport.on(customPluginEvent, ({ x }) => x * 2),
    ]
    cleanups.push(...disposes)

    const summoned: unknown[] = []
    cleanups.push(
      harness.rendererTransport.on(CoreBoxEvents.ui.summon, (payload) => {
        summoned.push(payload)
      }),
    )

    expect(await harness.rendererTransport.connectMuxPort()).toBe(true)

    // 1. Static built-in stream: core-box:search:session
    const chunks: unknown[] = []
    await new Promise<void>((resolve, reject) => {
      void harness.rendererTransport.stream(
        CoreBoxEvents.search.session,
        { surface: 'corebox', query: { text: 'tuff' } } as any,
        {
          onData: c => chunks.push(c),
          onError: reject,
          onEnd: resolve,
        },
      )
    })
    expect(chunks).toHaveLength(1)

    // 2. Static built-in unary RPC: plugin:api:list
    expect(await harness.rendererTransport.send(PluginEvents.api.list, {} as any)).toEqual({ plugins: [] })

    // 3. Static built-in main -> renderer push: core-box:ui:summon
    harness.mainTransport.broadcastToWindow(harness.senderId, CoreBoxEvents.ui.summon, {
      show: true,
      triggeredByShortcut: true,
      source: 'shortcut',
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(summoned).toHaveLength(1)

    // 4. Dynamic channel 256+: Frame 1 carries `ch`, Frame 2 omits `ch`
    expect(await harness.rendererTransport.send(customPluginEvent, { x: 21 })).toBe(42)
    expect(await harness.rendererTransport.send(customPluginEvent, { x: 5 })).toBe(10)

    // Assert exact wire frames!
    const sStart = observedClientToServerFrames.find((f: any) => f?.t === 's-start') as any
    expect(sStart.cid).toBe(getStaticChannelId('core-box:search:session'))
    expect('ch' in sStart).toBe(false)

    const sData = observedServerToClientFrames.find((f: any) => f?.t === 's-data') as any
    expect(sData.cid).toBe(getStaticChannelId('core-box:search:session'))
    expect('ch' in sData).toBe(false)

    const notifySummon = observedServerToClientFrames.find((f: any) => f?.t === 'notify') as any
    expect(notifySummon.cid).toBe(getStaticChannelId('core-box:ui:summon'))
    expect('ch' in notifySummon).toBe(false)

    const reqFrames = observedClientToServerFrames.filter((f: any) => f?.t === 'req') as any[]
    expect(reqFrames).toHaveLength(3)
    // Frame 0: plugin:api:list (static -> ZERO string channel name on Frame 1!)
    expect(reqFrames[0].cid).toBe(getStaticChannelId('plugin:api:list'))
    expect('ch' in reqFrames[0]).toBe(false)
    // Frame 1 & 2: third-party-plugin:demo:double (dynamic 256 -> ch on Frame 1, omitted on Frame 2!)
    expect(reqFrames[1].cid).toBe(256)
    expect(reqFrames[1].ch).toBe('third-party-plugin:demo:double')
    expect(reqFrames[2].cid).toBe(256)
    expect('ch' in reqFrames[2]).toBe(false)
  })

  it('preserves zero-dep preload tree-shaking hygiene across constants.ts, port-handoff.ts, static-channel-ids.ts, and sab-ring.ts', () => {
    const transportRoot = path.resolve(__dirname, '../../transport')
    const constantsSrc = readFileSync(path.join(transportRoot, 'sdk/constants.ts'), 'utf8')
    const portHandoffSrc = readFileSync(path.join(transportRoot, 'port-handoff.ts'), 'utf8')
    const staticIdsSrc = readFileSync(path.join(transportRoot, 'sdk/static-channel-ids.ts'), 'utf8')
    const sabRingSrc = readFileSync(path.join(transportRoot, 'sdk/sab-ring.ts'), 'utf8')

    // Zero imports in constants.ts, static-channel-ids.ts, and sab-ring.ts
    expect(constantsSrc).not.toMatch(/^\s*import\s+/m)
    expect(staticIdsSrc).not.toMatch(/^\s*import\s+/m)
    expect(sabRingSrc).not.toMatch(/^\s*import\s+/m)

    // port-handoff.ts must NEVER pull in mux-protocol, static-channel-ids, sab-ring, or full events
    expect(portHandoffSrc).not.toContain('mux-protocol')
    expect(portHandoffSrc).not.toContain('static-channel-ids')
    expect(portHandoffSrc).not.toContain('sab-ring')
    expect(portHandoffSrc).not.toMatch(/from\s+['"]\.\/events['"]/)
  })
})
