import process from 'node:process'
import {
  loadPluginPrelude,
  parsePluginHostLoadPayload,
  PluginHostChildError,
  type PluginPreludeLifecycleCall,
  type PluginPreludeRuntime
} from './plugin-host-child-runtime'
import { PluginHostChildCapabilityClient } from './plugin-host-child-capabilities'
import { PluginHostCallbackError, PluginHostChildCallbackRegistry } from './plugin-host-callbacks'
import { PluginHostChildResourceClient } from './plugin-host-resources'
import {
  isValidOfficialSlotId,
  PLUGIN_HOST_OFFICIAL_HOST_SHUTDOWN,
  PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG,
  PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
  PLUGIN_HOST_OFFICIAL_SLOT_FORCE_KILL,
  takePluginHostControlPort,
  takePluginHostOfficialSlotHandoff,
  type PluginHostControlPortLike
} from './plugin-host-bootstrap'
import { PluginHostSession, type PluginHostPendingRequest } from './plugin-host-session'
import { encodeHostWireValue } from './plugin-host-wire-codec'
import {
  HOST_PROTOCOL_VERSION,
  type HostInit,
  type HostMessageOwner,
  type HostWireMessage,
  type PluginHostViolationCode,
  type StableHostError
} from './plugin-host-wire'

interface UtilityMessageEvent {
  readonly data: unknown
  readonly ports?: UtilityMessagePort[]
}

interface UtilityMessagePort extends PluginHostControlPortLike {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: UtilityMessageEvent) => void): void
  on(event: 'close', listener: () => void): void
  off(event: 'message', listener: (event: UtilityMessageEvent) => void): void
  off(event: 'close', listener: () => void): void
  start(): void
  close(): void
}

interface UtilityParentPort {
  once(event: 'message', listener: (event: UtilityMessageEvent) => void): void
  on?(event: 'message', listener: (event: UtilityMessageEvent) => void): void
  off?(event: 'message', listener: (event: UtilityMessageEvent) => void): void
  postMessage?(message: unknown): void
}

interface UtilityProcessShape {
  readonly argv?: readonly string[]
  readonly parentPort?: UtilityParentPort
  once(event: 'disconnect', listener: () => void): void
  exit(code?: number): never
}

const MAX_OFFICIAL_MULTIPLEX_SLOTS = 128

function stableError(code: string): StableHostError {
  return Object.freeze({ code })
}

function childErrorCode(error: unknown, fallback: string): string {
  return error instanceof PluginHostChildError ? error.code : fallback
}

function readInitialOwner(value: unknown): HostMessageOwner {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
  const expectedKeys = new Set([
    'protocolVersion',
    'activationHandle',
    'hostGeneration',
    'type',
    'requestId',
    'handshakeNonce'
  ])
  const ownKeys = Reflect.ownKeys(value)
  if (ownKeys.length !== expectedKeys.size) throw new Error()
  const fields: Record<string, unknown> = {}
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !expectedKeys.has(key)) throw new Error()
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) throw new Error()
    fields[key] = descriptor.value
  }
  if (
    fields.protocolVersion !== HOST_PROTOCOL_VERSION ||
    fields.type !== 'host-init' ||
    typeof fields.activationHandle !== 'string' ||
    fields.activationHandle.length < 1 ||
    fields.activationHandle.length > 128 ||
    !Number.isSafeInteger(fields.hostGeneration) ||
    Number(fields.hostGeneration) < 1
  ) {
    throw new Error()
  }
  return Object.freeze({
    protocolVersion: HOST_PROTOCOL_VERSION,
    activationHandle: fields.activationHandle,
    hostGeneration: Number(fields.hostGeneration)
  })
}

/**
 * Self-contained activation slot owning its own control port, wire session, hardened VM context,
 * capability/callback/resource registries, and cancellation scopes.
 *
 * Used identically for Tier-1 isolated single-activation processes and Tier-2 multiplexed
 * verified official host slots (zero shared mutable state across sibling activations).
 */
class PluginHostActivationSlot {
  private controlPort: UtilityMessagePort | null
  private session: PluginHostSession | null = null
  private runtime: PluginPreludeRuntime | null = null
  private capabilityClient: PluginHostChildCapabilityClient | null = null
  private callbackRegistry: PluginHostChildCallbackRegistry | null = null
  private resourceClient: PluginHostChildResourceClient | null = null
  private owner: HostMessageOwner | null = null
  private stopping = false
  private childRequestId = 0
  private readonly activeLifecycle = new Map<number, PluginPreludeLifecycleCall>()
  private readonly activeCallbacks = new Map<number, PluginPreludeLifecycleCall>()

  private readonly onMessage = (event: UtilityMessageEvent): void => {
    this.handleControlMessage(event)
  }

  private readonly onClose = (): void => {
    this.terminate(0)
  }

  constructor(
    controlPort: UtilityMessagePort,
    private readonly onTerminated: (code: number) => void
  ) {
    this.controlPort = controlPort
  }

  start(): void {
    if (this.stopping || !this.controlPort) return
    try {
      this.controlPort.on('message', this.onMessage)
      this.controlPort.on('close', this.onClose)
      this.controlPort.start()
    } catch {
      this.terminate(1)
    }
  }

  terminate(code: number): void {
    if (this.stopping) return
    this.stopping = true
    this.session?.close()
    this.session = null
    for (const call of this.activeLifecycle.values()) call.cancel()
    this.activeLifecycle.clear()
    for (const call of this.activeCallbacks.values()) call.cancel()
    this.activeCallbacks.clear()
    this.runtime?.shutdown()
    this.runtime = null
    this.capabilityClient?.close()
    this.capabilityClient = null
    this.callbackRegistry?.close()
    this.callbackRegistry = null
    this.resourceClient?.close()
    this.resourceClient = null
    try {
      this.controlPort?.off('message', this.onMessage)
      this.controlPort?.off('close', this.onClose)
      this.controlPort?.close()
    } catch {
      // Slot termination / process exit remains the final resource barrier.
    }
    this.controlPort = null
    this.onTerminated(code)
  }

  private allocateChildRequestId = (): number => {
    this.childRequestId += 1
    return this.childRequestId
  }

  private failProtocol = (code: PluginHostViolationCode): void => {
    if (this.stopping) return
    if (this.owner && this.controlPort) {
      const violation: HostWireMessage = {
        ...this.owner,
        type: 'violation',
        requestId: this.allocateChildRequestId(),
        error: stableError(code) as StableHostError & { code: PluginHostViolationCode }
      }
      try {
        this.controlPort.postMessage(violation)
      } catch {
        // A broken port cannot receive diagnostics; termination is authoritative.
      }
    }
    this.terminate(1)
  }

  private send(message: HostWireMessage, options?: { preEncoded?: boolean }): void {
    if (this.stopping || !this.session || !this.controlPort) return
    try {
      const wireMessage = this.session.accept('child-to-main', message, options)
      this.controlPort.postMessage(wireMessage)
    } catch {
      this.failProtocol('PLUGIN_HOST_VIOLATION_PROTOCOL')
    }
  }

  private rejectPending = (pending: PluginHostPendingRequest): void => {
    if (pending.requestType === 'capability-call' && pending.direction === 'child-to-main') {
      this.capabilityClient?.rejectFromSession(pending.requestId)
      return
    }
    if (pending.direction !== 'main-to-child') return
    if (pending.requestType === 'callback-call') {
      const active = this.activeCallbacks.get(pending.requestId)
      if (!active) return
      this.activeCallbacks.delete(pending.requestId)
      active.cancel()
      void active.completion.then(() => {
        if (this.stopping || !this.owner) return
        this.send({
          ...this.owner,
          type: 'callback-result',
          requestId: pending.requestId,
          ok: false,
          error: stableError('PLUGIN_HOST_CHILD_CANCELLED')
        })
      })
      return
    }
    const active = this.activeLifecycle.get(pending.requestId)
    if (!active) return
    this.activeLifecycle.delete(pending.requestId)
    active.cancel()
    void active.completion.then(() => {
      if (this.stopping || !this.owner) return
      this.send({
        ...this.owner,
        type: 'lifecycle-result',
        requestId: pending.requestId,
        ok: false,
        error: stableError('PLUGIN_HOST_CHILD_CANCELLED')
      })
    })
  }

  private initializeSession(value: unknown): void {
    try {
      this.owner = readInitialOwner(value)
      this.session = new PluginHostSession({
        owner: this.owner,
        endpoint: 'child',
        codec: {
          registerCallback: (resolvedOwner, callback, context) => {
            if (!this.callbackRegistry || context.messageType !== 'capability-call') {
              throw new Error()
            }
            return this.callbackRegistry.register(callback, context.requestId, resolvedOwner)
          },
          unregisterCallback: (resolvedOwner, id, context) => {
            this.callbackRegistry?.unregister(id, context.requestId, resolvedOwner)
          },
          resolveResource: (_resolvedOwner, id, kind) => this.resourceClient?.resolve(id, kind),
          releaseResource: (_resolvedOwner, id, kind, resource) => {
            if (kind === 'callback' || !this.resourceClient?.inspect(resource)) throw new Error()
            this.resourceClient.releaseFromHost(id, kind)
          }
        },
        onPendingRejected: this.rejectPending,
        onFatalViolation: () => undefined
      })
      const init = this.session.accept('main-to-child', value) as HostInit
      this.send({
        ...this.owner,
        type: 'host-ready',
        requestId: init.requestId,
        handshakeNonce: init.handshakeNonce
      })
    } catch {
      this.failProtocol('PLUGIN_HOST_VIOLATION_PROTOCOL')
    }
  }

  private handleLoad(message: Extract<HostWireMessage, { type: 'host-load' }>): void {
    if (!this.owner || this.runtime) {
      this.failProtocol('PLUGIN_HOST_VIOLATION_STATE')
      return
    }
    try {
      const payload = parsePluginHostLoadPayload(message.payload)
      this.callbackRegistry = new PluginHostChildCallbackRegistry({
        owner: this.owner,
        maxCallbacks: payload.callbackLimits.maxCallbacks,
        maxConcurrent: payload.callbackLimits.maxConcurrentCallbacks
      })
      this.resourceClient = new PluginHostChildResourceClient({
        owner: this.owner,
        session: this.session!,
        allocateRequestId: this.allocateChildRequestId,
        postMessage: (wireMessage) => this.controlPort!.postMessage(wireMessage),
        onFatalViolation: this.failProtocol,
        onDisposed: (id) => this.callbackRegistry?.releaseResource(id),
        maxResources: payload.callbackLimits.maxResources
      })
      this.capabilityClient = new PluginHostChildCapabilityClient({
        owner: this.owner,
        session: this.session!,
        capabilityManifest: payload.capabilityManifest,
        callbacks: this.callbackRegistry,
        resources: this.resourceClient,
        allocateRequestId: this.allocateChildRequestId,
        postMessage: (wireMessage) => this.controlPort!.postMessage(wireMessage),
        onFatalViolation: this.failProtocol
      })
      this.runtime = loadPluginPrelude(payload, {
        invokeCapability: (capability, capabilityPayload, scopeId) =>
          this.capabilityClient!.invoke(capability, capabilityPayload, scopeId),
        cancelCapabilityScope: (scopeId) => this.capabilityClient?.cancelScope(scopeId),
        releaseCapabilityScope: (scopeId) => this.capabilityClient?.releaseScope(scopeId),
        cancelCapabilities: () => this.capabilityClient?.cancelAll(),
        inspectResource: (value) => this.resourceClient?.inspect(value) ?? null,
        disposeResource: (id, kind) => {
          if (!this.resourceClient) throw new Error()
          return this.resourceClient.dispose(id, kind)
        },
        onUnhandledError: () => this.failProtocol('PLUGIN_HOST_VIOLATION_RUNTIME')
      })
      this.send({
        ...this.owner,
        type: 'load-result',
        requestId: message.requestId,
        ok: true,
        result: { methods: this.runtime.methods }
      })
    } catch (error) {
      this.capabilityClient?.close()
      this.capabilityClient = null
      this.callbackRegistry?.close()
      this.callbackRegistry = null
      this.resourceClient?.close()
      this.resourceClient = null
      this.send({
        ...this.owner,
        type: 'load-result',
        requestId: message.requestId,
        ok: false,
        error: stableError(childErrorCode(error, 'PLUGIN_HOST_CHILD_SCRIPT_FAILED'))
      })
    }
  }

  private handleLifecycle(message: Extract<HostWireMessage, { type: 'lifecycle-call' }>): void {
    if (!this.owner || !this.runtime || this.activeLifecycle.has(message.requestId)) {
      this.failProtocol('PLUGIN_HOST_VIOLATION_STATE')
      return
    }
    const call = this.runtime.callLifecycle(message.method, message.payload)
    this.activeLifecycle.set(message.requestId, call)
    void call.promise.then(
      (result) => {
        if (this.stopping || this.activeLifecycle.get(message.requestId) !== call) return
        this.activeLifecycle.delete(message.requestId)
        try {
          const encodedResult = encodeHostWireValue(result)
          this.send(
            {
              ...this.owner!,
              type: 'lifecycle-result',
              requestId: message.requestId,
              ok: true,
              result: encodedResult
            },
            { preEncoded: true }
          )
        } catch {
          this.send({
            ...this.owner!,
            type: 'lifecycle-result',
            requestId: message.requestId,
            ok: false,
            error: stableError('PLUGIN_HOST_CHILD_RESULT_INVALID')
          })
        }
      },
      (error) => {
        if (this.stopping || this.activeLifecycle.get(message.requestId) !== call) return
        this.activeLifecycle.delete(message.requestId)
        this.send({
          ...this.owner!,
          type: 'lifecycle-result',
          requestId: message.requestId,
          ok: false,
          error: stableError(childErrorCode(error, 'PLUGIN_HOST_CHILD_LIFECYCLE_FAILED'))
        })
      }
    )
  }

  private handleCallback(message: Extract<HostWireMessage, { type: 'callback-call' }>): void {
    if (!this.owner || !this.callbackRegistry || !this.runtime || !Array.isArray(message.payload)) {
      this.failProtocol('PLUGIN_HOST_VIOLATION_PROTOCOL')
      return
    }
    const call = this.runtime.callCallback(() =>
      this.callbackRegistry!.invoke(message.callbackId, message.payload as unknown[], this.owner!)
    )
    this.activeCallbacks.set(message.requestId, call)
    void call.promise.then(
      (result) => {
        if (this.stopping || this.activeCallbacks.get(message.requestId) !== call) return
        this.activeCallbacks.delete(message.requestId)
        this.send({
          ...this.owner!,
          type: 'callback-result',
          requestId: message.requestId,
          ok: true,
          result
        })
      },
      (error: unknown) => {
        if (this.stopping || this.activeCallbacks.get(message.requestId) !== call) return
        this.activeCallbacks.delete(message.requestId)
        this.send({
          ...this.owner!,
          type: 'callback-result',
          requestId: message.requestId,
          ok: false,
          error: stableError(
            error instanceof PluginHostCallbackError ? error.code : 'PLUGIN_HOST_CALLBACK_FAILED'
          )
        })
      }
    )
  }

  private handleControlMessage(event: UtilityMessageEvent): void {
    if (this.stopping) return
    if (!this.session) {
      this.initializeSession(event.data)
      return
    }

    let message: HostWireMessage
    try {
      message = this.session.accept('main-to-child', event.data)
    } catch {
      this.failProtocol('PLUGIN_HOST_VIOLATION_PROTOCOL')
      return
    }

    switch (message.type) {
      case 'host-load':
        this.handleLoad(message)
        return
      case 'heartbeat':
        this.send({
          ...this.owner!,
          type: 'heartbeat-result',
          requestId: message.requestId
        })
        return
      case 'lifecycle-call':
        this.handleLifecycle(message)
        return
      case 'capability-result':
        this.capabilityClient?.acceptResult(message)
        return
      case 'callback-call':
        this.handleCallback(message)
        return
      case 'cancel':
        return
      case 'resource-dispose':
        try {
          if (message.resourceKind === 'callback') throw new Error()
          this.resourceClient?.releaseFromHost(message.resourceId, message.resourceKind)
        } catch {
          this.failProtocol('PLUGIN_HOST_VIOLATION_PROTOCOL')
        }
        return
      case 'shutdown':
        this.terminate(0)
        return
      default:
        this.failProtocol('PLUGIN_HOST_VIOLATION_STATE')
    }
  }
}

const runtimeProcess = process as unknown as UtilityProcessShape
const parentPort = runtimeProcess.parentPort
const isOfficialMultiplexMode =
  Array.isArray(runtimeProcess.argv) &&
  runtimeProcess.argv.includes(PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG)

let processExiting = false

function exitProcess(code: number): void {
  if (processExiting) return
  processExiting = true
  setImmediate(() => runtimeProcess.exit(code))
}

if (isOfficialMultiplexMode) {
  const slots = new Map<string, PluginHostActivationSlot>()

  const notifySlotExited = (slotId: string, exitCode: number): void => {
    try {
      parentPort?.postMessage?.({
        type: PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
        slotId,
        exitCode
      })
    } catch {
      // Parent disconnect will terminate the host process.
    }
  }

  const shutdownAllSlotsAndExit = (code: number): void => {
    if (processExiting) return
    processExiting = true
    for (const [slotId, slot] of [...slots.entries()]) {
      slots.delete(slotId)
      slot.terminate(code)
    }
    setImmediate(() => runtimeProcess.exit(code))
  }

  const handleOfficialParentMessage = (event: UtilityMessageEvent): void => {
    if (processExiting) return
    const data = event?.data as { type?: unknown; slotId?: unknown } | null | undefined
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      if (data.type === PLUGIN_HOST_OFFICIAL_HOST_SHUTDOWN) {
        shutdownAllSlotsAndExit(0)
        return
      }
      if (
        data.type === PLUGIN_HOST_OFFICIAL_SLOT_FORCE_KILL &&
        isValidOfficialSlotId(data.slotId)
      ) {
        const slot = slots.get(data.slotId)
        if (slot) {
          slot.terminate(1)
        } else {
          notifySlotExited(data.slotId, 0)
        }
        return
      }
    }

    const handoff = takePluginHostOfficialSlotHandoff(event)
    if (!handoff) {
      return
    }
    if (slots.has(handoff.slotId) || slots.size >= MAX_OFFICIAL_MULTIPLEX_SLOTS) {
      try {
        handoff.port.close()
      } catch {
        // Ignore close errors for rejected handoffs.
      }
      if (!slots.has(handoff.slotId)) {
        notifySlotExited(handoff.slotId, 1)
      }
      return
    }

    const slot = new PluginHostActivationSlot(handoff.port as UtilityMessagePort, (exitCode) => {
      if (slots.get(handoff.slotId) === slot) {
        slots.delete(handoff.slotId)
      }
      if (!processExiting) {
        notifySlotExited(handoff.slotId, exitCode)
      }
    })
    slots.set(handoff.slotId, slot)
    slot.start()
  }

  runtimeProcess.once('disconnect', () => shutdownAllSlotsAndExit(0))
  if (parentPort && typeof parentPort.on === 'function') {
    parentPort.on('message', handleOfficialParentMessage)
  } else {
    shutdownAllSlotsAndExit(1)
  }
} else {
  let activeSlot: PluginHostActivationSlot | null = null

  const shutdownIsolated = (code: number): void => {
    if (activeSlot) {
      const slot = activeSlot
      activeSlot = null
      slot.terminate(code)
      return
    }
    exitProcess(code)
  }

  const acceptControlPort = (event: UtilityMessageEvent): void => {
    const accepted = takePluginHostControlPort(event)
    if (!accepted) {
      exitProcess(1)
      return
    }
    activeSlot = new PluginHostActivationSlot(accepted as UtilityMessagePort, (exitCode) => {
      activeSlot = null
      exitProcess(exitCode)
    })
    activeSlot.start()
  }

  runtimeProcess.once('disconnect', () => shutdownIsolated(0))
  if (parentPort) parentPort.once('message', acceptControlPort)
  else exitProcess(1)
}
