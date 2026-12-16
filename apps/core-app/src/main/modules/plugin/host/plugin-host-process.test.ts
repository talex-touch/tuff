import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_HOST_CONTROL_PORT_HANDOFF,
  PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG,
  PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
  PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF
} from './plugin-host-bootstrap'
import { HOST_PROTOCOL_VERSION, type HostWireMessage } from './plugin-host-wire'

class FakeControlPort {
  readonly sent: HostWireMessage[] = []
  started = false
  closed = false
  private readonly listeners = new Map<string, Set<(event?: { data: unknown }) => void>>()

  postMessage(message: unknown): void {
    this.sent.push(message as HostWireMessage)
  }

  on(event: string, listener: (event?: { data: unknown }) => void): void {
    const listeners = this.listeners.get(event) ?? new Set()
    listeners.add(listener)
    this.listeners.set(event, listeners)
  }

  off(event: string, listener: (event?: { data: unknown }) => void): void {
    this.listeners.get(event)?.delete(listener)
  }

  start(): void {
    this.started = true
  }

  close(): void {
    this.closed = true
  }

  emitMessage(data: unknown): void {
    for (const listener of [...(this.listeners.get('message') ?? [])]) listener({ data })
  }
}

afterEach(() => {
  vi.doUnmock('node:process')
  vi.doUnmock('./plugin-host-child-runtime')
  vi.resetModules()
})

describe('plugin host child process endpoint', () => {
  it('acknowledges heartbeat in the control-port loop without invoking Prelude lifecycle', async () => {
    let acceptPort!: (event: unknown) => void
    const runtimeProcess = {
      parentPort: {
        once: vi.fn((_event: string, listener: (event: unknown) => void) => {
          acceptPort = listener
        })
      },
      once: vi.fn(),
      exit: vi.fn()
    }
    const callLifecycle = vi.fn()
    const runtime = {
      methods: Object.freeze([]),
      callLifecycle,
      callCallback: vi.fn(),
      shutdown: vi.fn()
    }
    class MockPluginHostChildError extends Error {
      constructor(readonly code: string) {
        super(code)
      }
    }

    vi.doMock('node:process', () => ({ default: runtimeProcess }))
    vi.doMock('./plugin-host-child-runtime', () => ({
      PluginHostChildError: MockPluginHostChildError,
      parsePluginHostLoadPayload: vi.fn(() => ({
        callbackLimits: {
          maxCallbacks: 4,
          maxConcurrentCallbacks: 2,
          maxResources: 4
        },
        capabilityManifest: Object.freeze([])
      })),
      loadPluginPrelude: vi.fn(() => runtime)
    }))

    await import('./plugin-host-process')
    const port = new FakeControlPort()
    acceptPort({ data: PLUGIN_HOST_CONTROL_PORT_HANDOFF, ports: [port] })
    expect(port.started).toBe(true)

    const owner = {
      protocolVersion: HOST_PROTOCOL_VERSION,
      activationHandle: 'child-heartbeat-owner',
      hostGeneration: 3
    } as const
    port.emitMessage({
      ...owner,
      type: 'host-init',
      requestId: 1,
      handshakeNonce: 'main-issued-nonce'
    })
    port.emitMessage({ ...owner, type: 'host-load', requestId: 2, payload: null })
    port.emitMessage({ ...owner, type: 'heartbeat', requestId: 3 })

    expect(port.sent).toContainEqual({ ...owner, type: 'heartbeat-result', requestId: 3 })
    expect(callLifecycle).not.toHaveBeenCalled()
    expect(runtimeProcess.exit).not.toHaveBeenCalled()
  })

  it('multiplexes isolated slots in --tuff-official-host mode without letting one slot terminate siblings', async () => {
    let onParentMessage!: (event: unknown) => void
    const parentPosted: unknown[] = []
    const runtimeProcess = {
      argv: ['node', 'plugin-host.js', PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG],
      parentPort: {
        once: vi.fn(),
        on: vi.fn((_event: string, listener: (event: unknown) => void) => {
          onParentMessage = listener
        }),
        postMessage: vi.fn((message: unknown) => {
          parentPosted.push(message)
        })
      },
      once: vi.fn(),
      exit: vi.fn()
    }
    const shutdowns: ReturnType<typeof vi.fn>[] = []
    class MockPluginHostChildError extends Error {
      constructor(readonly code: string) {
        super(code)
      }
    }

    vi.doMock('node:process', () => ({ default: runtimeProcess }))
    vi.doMock('./plugin-host-child-runtime', () => ({
      PluginHostChildError: MockPluginHostChildError,
      parsePluginHostLoadPayload: vi.fn(() => ({
        callbackLimits: {
          maxCallbacks: 4,
          maxConcurrentCallbacks: 2,
          maxResources: 4
        },
        capabilityManifest: Object.freeze([])
      })),
      loadPluginPrelude: vi.fn(() => {
        const shutdown = vi.fn()
        shutdowns.push(shutdown)
        return {
          methods: Object.freeze([]),
          callLifecycle: vi.fn(),
          callCallback: vi.fn(),
          shutdown
        }
      })
    }))

    await import('./plugin-host-process')

    const portA = new FakeControlPort()
    const portB = new FakeControlPort()
    onParentMessage({
      data: { type: PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF, slotId: 'slot-a' },
      ports: [portA]
    })
    onParentMessage({
      data: { type: PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF, slotId: 'slot-b' },
      ports: [portB]
    })

    const ownerA = {
      protocolVersion: HOST_PROTOCOL_VERSION,
      activationHandle: 'official-slot-a',
      hostGeneration: 1
    } as const
    const ownerB = {
      protocolVersion: HOST_PROTOCOL_VERSION,
      activationHandle: 'official-slot-b',
      hostGeneration: 2
    } as const

    portA.emitMessage({ ...ownerA, type: 'host-init', requestId: 1, handshakeNonce: 'nonce-a' })
    portA.emitMessage({ ...ownerA, type: 'host-load', requestId: 2, payload: null })
    portB.emitMessage({ ...ownerB, type: 'host-init', requestId: 1, handshakeNonce: 'nonce-b' })
    portB.emitMessage({ ...ownerB, type: 'host-load', requestId: 2, payload: null })

    // Shutting down slot A terminates only slot A and notifies main; shared process stays alive!
    portA.emitMessage({ ...ownerA, type: 'shutdown', requestId: 3 })
    expect(portA.closed).toBe(true)
    expect(shutdowns[0]).toHaveBeenCalledTimes(1)
    expect(shutdowns[1]).not.toHaveBeenCalled()
    expect(parentPosted).toContainEqual({
      type: PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
      slotId: 'slot-a',
      exitCode: 0
    })
    expect(runtimeProcess.exit).not.toHaveBeenCalled()

    // Sibling slot B keeps working unaffected
    portB.emitMessage({ ...ownerB, type: 'heartbeat', requestId: 3 })
    expect(portB.sent).toContainEqual({ ...ownerB, type: 'heartbeat-result', requestId: 3 })
    expect(portB.closed).toBe(false)
  })
})
