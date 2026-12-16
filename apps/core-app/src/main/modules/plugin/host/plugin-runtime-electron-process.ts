import { lstatSync } from 'node:fs'
import {
  MessageChannelMain,
  utilityProcess,
  type ForkOptions,
  type MessagePortMain,
  type UtilityProcess
} from 'electron'
import {
  isValidOfficialSlotId,
  PLUGIN_HOST_CONTROL_PORT_HANDOFF,
  PLUGIN_HOST_OFFICIAL_HOST_SHUTDOWN,
  PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG,
  PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
  PLUGIN_HOST_OFFICIAL_SLOT_FORCE_KILL,
  PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF
} from './plugin-host-bootstrap'
import type {
  PluginRuntimeChildAdapter,
  PluginRuntimeControlPortAdapter,
  PluginRuntimeHostResourceLimits,
  PluginRuntimeProcessFactory,
  PluginRuntimeSpawnResult,
  PluginRuntimeTier
} from './plugin-runtime-host'

export const PLUGIN_RUNTIME_SERVICE_NAME = 'tuff-plugin-host' as const
export const PLUGIN_OFFICIAL_RUNTIME_SERVICE_NAME = 'tuff-official-plugin-host' as const

const DEFAULT_OFFICIAL_HOST_MIN_OLD_SPACE_MB = 256
const DEFAULT_SLOT_FORCE_KILL_GRACE_MS = 500
const DEFAULT_OFFICIAL_HOST_IDLE_MS = 5 * 60 * 1000

export interface ElectronPluginRuntimeProcessFactoryOptions {
  /** Maintain at most 1 pre-warmed blank isolated standby utilityProcess (0 forks at boot). */
  standbyPool?: boolean
  /** Multiplex cryptographically verified official plugins inside 1 shared utilityProcess. */
  officialSharedHost?: boolean
  /** Grace window before escalating a stuck shared slot forceKill to hard shared process kill. */
  slotForceKillGraceMs?: number
  /** Idle timeout (ms) before reaping an empty official shared host (0 disables idle reaping). */
  officialHostIdleMs?: number
}

export function createElectronPluginRuntimeForkOptions(
  limits: Readonly<PluginRuntimeHostResourceLimits>
): Readonly<ForkOptions> {
  const execArgv = [`--max-old-space-size=${limits.maxOldSpaceMb}`]
  const stdio: Array<'ignore' | 'pipe' | 'inherit'> = ['ignore', 'ignore', 'ignore']
  Object.freeze(execArgv)
  Object.freeze(stdio)
  return Object.freeze({
    env: Object.freeze({}),
    execArgv,
    serviceName: PLUGIN_RUNTIME_SERVICE_NAME,
    stdio
  })
}

export function createElectronOfficialHostForkOptions(
  limits: Readonly<PluginRuntimeHostResourceLimits>
): Readonly<ForkOptions> {
  const oldSpaceMb = Math.max(limits.maxOldSpaceMb, DEFAULT_OFFICIAL_HOST_MIN_OLD_SPACE_MB)
  const execArgv = [`--max-old-space-size=${oldSpaceMb}`]
  const stdio: Array<'ignore' | 'pipe' | 'inherit'> = ['ignore', 'ignore', 'ignore']
  Object.freeze(execArgv)
  Object.freeze(stdio)
  return Object.freeze({
    env: Object.freeze({}),
    execArgv,
    serviceName: PLUGIN_OFFICIAL_RUNTIME_SERVICE_NAME,
    stdio
  })
}

class ElectronPluginRuntimeControlPort implements PluginRuntimeControlPortAdapter {
  private closed = false
  private readonly listeners = new Set<(event: Electron.MessageEvent) => void>()

  constructor(private readonly port: MessagePortMain) {}

  postMessage(message: unknown): void {
    if (this.closed) throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_CLOSED')
    this.port.postMessage(message)
  }

  onMessage(listener: (message: unknown) => void): () => void {
    if (this.closed) throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_CLOSED')
    const wrapped = (event: Electron.MessageEvent): void => listener(event.data)
    this.listeners.add(wrapped)
    this.port.on('message', wrapped)
    let listening = true
    return () => {
      if (!listening) return
      listening = false
      this.listeners.delete(wrapped)
      this.port.off('message', wrapped)
    }
  }

  start(): void {
    if (this.closed) throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_CLOSED')
    this.port.start()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const listener of this.listeners) this.port.off('message', listener)
    this.listeners.clear()
    this.port.close()
  }
}

class ElectronPluginRuntimeChild implements PluginRuntimeChildAdapter {
  private spawned: boolean
  private exited = false
  private transferred = false
  private readonly exitListeners = new Set<() => void>()
  private readonly spawnWaiters = new Set<{
    resolve(): void
    reject(): void
  }>()

  private readonly handleSpawn = (): void => {
    if (this.spawned || this.exited) return
    this.spawned = true
    this.child.off('spawn', this.handleSpawn)
    for (const waiter of this.spawnWaiters) waiter.resolve()
    this.spawnWaiters.clear()
  }

  private readonly handleExit = (): void => {
    if (this.exited) return
    this.exited = true
    this.child.off('spawn', this.handleSpawn)
    this.child.off('exit', this.handleExit)
    for (const waiter of this.spawnWaiters) waiter.reject()
    this.spawnWaiters.clear()
    for (const listener of [...this.exitListeners]) listener()
    this.exitListeners.clear()
  }

  constructor(private readonly child: UtilityProcess) {
    this.spawned = child.pid !== undefined
    try {
      child.on('exit', this.handleExit)
      if (!this.spawned) child.on('spawn', this.handleSpawn)
    } catch (error) {
      try {
        child.off('spawn', this.handleSpawn)
      } catch {
        // Factory rollback terminates a child whose listener acquisition failed.
      }
      try {
        child.off('exit', this.handleExit)
      } catch {
        // Factory rollback terminates a child whose listener acquisition failed.
      }
      throw error
    }
  }

  get isExited(): boolean {
    return this.exited
  }

  get processId(): number | undefined {
    return this.child.pid
  }

  async transferControlPort(port: unknown): Promise<void> {
    if (this.transferred || !port || typeof port !== 'object') {
      throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED')
    }
    const childPort = port as MessagePortMain
    try {
      if (this.exited) throw new Error()
      await this.waitForSpawn()
      if (this.exited) throw new Error()
      this.child.postMessage(PLUGIN_HOST_CONTROL_PORT_HANDOFF, [childPort])
      this.transferred = true
    } catch {
      try {
        childPort.close()
      } catch {
        // The failed transfer still owns no usable child-side port.
      }
      throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED')
    }
  }

  onExit(listener: () => void): () => void {
    if (this.exited) {
      queueMicrotask(listener)
      return () => undefined
    }
    this.exitListeners.add(listener)
    return () => this.exitListeners.delete(listener)
  }

  async forceKill(): Promise<void> {
    if (!this.exited) this.child.kill()
  }

  private waitForSpawn(): Promise<void> {
    if (this.spawned) return Promise.resolve()
    if (this.exited) return Promise.reject(new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED'))
    return new Promise<void>((resolve, reject) => {
      this.spawnWaiters.add({
        resolve,
        reject: () => reject(new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED'))
      })
    })
  }
}

interface StandbyEntry {
  readonly artifactPath: string
  readonly maxOldSpaceMb: number
  readonly child: ElectronPluginRuntimeChild
  readonly controlPort: ElectronPluginRuntimeControlPort
  readonly childPort: MessagePortMain
  disposeExitWatch: () => void
}

class OfficialSharedSlotChild implements PluginRuntimeChildAdapter {
  private exited = false
  private transferred = false
  private forceKillTimer: NodeJS.Timeout | null = null
  private readonly exitListeners = new Set<() => void>()

  constructor(
    readonly slotId: string,
    private readonly host: OfficialSharedHostProcess,
    private readonly slotForceKillGraceMs: number
  ) {}

  get processId(): number | undefined {
    return this.exited ? undefined : this.host.processId
  }

  async transferControlPort(port: unknown): Promise<void> {
    if (this.transferred || !port || typeof port !== 'object') {
      throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED')
    }
    const childPort = port as MessagePortMain
    try {
      if (this.exited || this.host.isExited) throw new Error()
      await this.host.waitForSpawn()
      if (this.exited || this.host.isExited) throw new Error()
      this.host.transferSlotPort(this.slotId, childPort)
      this.transferred = true
    } catch {
      try {
        childPort.close()
      } catch {
        // The failed transfer still owns no usable child-side port.
      }
      this.markExited()
      throw new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED')
    }
  }

  onExit(listener: () => void): () => void {
    if (this.exited) {
      queueMicrotask(listener)
      return () => undefined
    }
    this.exitListeners.add(listener)
    return () => this.exitListeners.delete(listener)
  }

  async forceKill(): Promise<void> {
    if (this.exited) return
    if (!this.transferred) {
      this.markExited()
      return
    }
    this.host.requestSlotForceKill(this.slotId)
    if (!this.forceKillTimer && this.slotForceKillGraceMs > 0) {
      this.forceKillTimer = setTimeout(() => {
        this.forceKillTimer = null
        if (!this.exited) {
          // A runaway synchronous loop inside a slot blocked the shared event loop;
          // terminate the shared OS process as the authoritative hard barrier.
          this.host.hardKill()
        }
      }, this.slotForceKillGraceMs)
      this.forceKillTimer.unref?.()
    }
  }

  markExited(): void {
    if (this.exited) return
    this.exited = true
    if (this.forceKillTimer) {
      clearTimeout(this.forceKillTimer)
      this.forceKillTimer = null
    }
    this.host.detachSlot(this.slotId, this)
    for (const listener of [...this.exitListeners]) listener()
    this.exitListeners.clear()
  }
}

class OfficialSharedHostProcess {
  private spawned: boolean
  private exited = false
  private idleTimer: NodeJS.Timeout | null = null
  private readonly slots = new Map<string, OfficialSharedSlotChild>()
  private readonly spawnWaiters = new Set<{
    resolve(): void
    reject(): void
  }>()

  private readonly handleSpawn = (): void => {
    if (this.spawned || this.exited) return
    this.spawned = true
    this.child.off('spawn', this.handleSpawn)
    for (const waiter of this.spawnWaiters) waiter.resolve()
    this.spawnWaiters.clear()
  }

  private readonly handleMessage = (rawMessage: unknown): void => {
    if (this.exited) return
    const data =
      rawMessage &&
      typeof rawMessage === 'object' &&
      'data' in (rawMessage as Record<string, unknown>)
        ? (rawMessage as { data: unknown }).data
        : rawMessage
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const record = data as { type?: unknown; slotId?: unknown }
    if (record.type === PLUGIN_HOST_OFFICIAL_SLOT_EXITED && isValidOfficialSlotId(record.slotId)) {
      this.slots.get(record.slotId)?.markExited()
    }
  }

  private readonly handleExit = (): void => {
    if (this.exited) return
    this.exited = true
    this.clearIdleTimer()
    this.child.off('spawn', this.handleSpawn)
    this.child.off('message', this.handleMessage)
    this.child.off('exit', this.handleExit)
    for (const waiter of this.spawnWaiters) waiter.reject()
    this.spawnWaiters.clear()
    for (const slot of [...this.slots.values()]) {
      slot.markExited()
    }
    this.slots.clear()
    this.onHostExited(this)
  }

  constructor(
    readonly artifactPath: string,
    private readonly child: UtilityProcess,
    private readonly slotForceKillGraceMs: number,
    private readonly idleReapMs: number,
    private readonly onHostExited: (host: OfficialSharedHostProcess) => void
  ) {
    this.spawned = child.pid !== undefined
    try {
      child.on('exit', this.handleExit)
      child.on('message', this.handleMessage)
      if (!this.spawned) child.on('spawn', this.handleSpawn)
    } catch (error) {
      try {
        child.off('spawn', this.handleSpawn)
        child.off('message', this.handleMessage)
        child.off('exit', this.handleExit)
      } catch {
        // Ignore rollback listener removal errors.
      }
      throw error
    }
  }

  get isExited(): boolean {
    return this.exited
  }

  get processId(): number | undefined {
    return this.child.pid
  }

  get activeSlotCount(): number {
    return this.slots.size
  }

  createSlot(slotId: string): OfficialSharedSlotChild {
    this.clearIdleTimer()
    const slot = new OfficialSharedSlotChild(slotId, this, this.slotForceKillGraceMs)
    this.slots.set(slotId, slot)
    return slot
  }

  detachSlot(slotId: string, slot: OfficialSharedSlotChild): void {
    if (this.slots.get(slotId) === slot) {
      this.slots.delete(slotId)
    }
    if (!this.exited && this.slots.size === 0 && this.idleReapMs > 0) {
      this.scheduleIdleReap()
    }
  }

  waitForSpawn(): Promise<void> {
    if (this.spawned) return Promise.resolve()
    if (this.exited) return Promise.reject(new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED'))
    return new Promise<void>((resolve, reject) => {
      this.spawnWaiters.add({
        resolve,
        reject: () => reject(new Error('PLUGIN_RUNTIME_CONTROL_PORT_TRANSFER_FAILED'))
      })
    })
  }

  transferSlotPort(slotId: string, childPort: MessagePortMain): void {
    this.child.postMessage(
      {
        type: PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF,
        slotId
      },
      [childPort]
    )
  }

  requestSlotForceKill(slotId: string): void {
    if (this.exited) return
    try {
      this.child.postMessage({
        type: PLUGIN_HOST_OFFICIAL_SLOT_FORCE_KILL,
        slotId
      })
    } catch {
      this.hardKill()
    }
  }

  gracefulShutdown(): void {
    this.clearIdleTimer()
    if (this.exited) return
    try {
      this.child.postMessage({ type: PLUGIN_HOST_OFFICIAL_HOST_SHUTDOWN })
    } catch {
      this.hardKill()
      return
    }
    // Always ensure the process terminates if it fails to exit on shutdown signal.
    const killTimer = setTimeout(() => {
      if (!this.exited) this.hardKill()
    }, this.slotForceKillGraceMs)
    killTimer.unref?.()
  }

  hardKill(): void {
    this.clearIdleTimer()
    if (!this.exited) {
      try {
        this.child.kill()
      } catch {
        // Process may already be gone.
      }
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleReap(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.exited && this.slots.size === 0) {
        this.gracefulShutdown()
      }
    }, this.idleReapMs)
    this.idleTimer.unref?.()
  }
}

export class ElectronPluginRuntimeProcessFactory implements PluginRuntimeProcessFactory {
  private readonly standbyPoolEnabled: boolean
  private readonly officialSharedHostEnabled: boolean
  private readonly slotForceKillGraceMs: number
  private readonly officialHostIdleMs: number

  private standby: StandbyEntry | null = null
  private standbyReplenishScheduled = false
  private officialHost: OfficialSharedHostProcess | null = null
  private officialSlotSequence = 0
  private disposed = false

  constructor(options: ElectronPluginRuntimeProcessFactoryOptions = {}) {
    this.standbyPoolEnabled = options.standbyPool === true
    this.officialSharedHostEnabled = options.officialSharedHost !== false
    this.slotForceKillGraceMs = options.slotForceKillGraceMs ?? DEFAULT_SLOT_FORCE_KILL_GRACE_MS
    this.officialHostIdleMs = options.officialHostIdleMs ?? DEFAULT_OFFICIAL_HOST_IDLE_MS
  }

  artifactExists(artifactPath: string): boolean {
    try {
      return lstatSync(artifactPath).isFile()
    } catch {
      return false
    }
  }

  /**
   * Explicitly pre-warm at most 1 blank isolated standby utilityProcess (never called at boot
   * automatically; safe no-op if a matching standby is already warm or factory is disposed).
   */
  warmStandby(
    artifactPath: string,
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
  ): void {
    if (this.disposed || !this.standbyPoolEnabled) return
    if (
      this.standby &&
      !this.standby.child.isExited &&
      this.standby.artifactPath === artifactPath &&
      this.standby.maxOldSpaceMb === resourceLimits.maxOldSpaceMb
    ) {
      return
    }
    this.discardStandby()
    try {
      const created = this.spawnFreshIsolated(artifactPath, resourceLimits)
      const entry: StandbyEntry = {
        artifactPath,
        maxOldSpaceMb: resourceLimits.maxOldSpaceMb,
        child: created.child,
        controlPort: created.controlPort,
        childPort: created.childPort,
        disposeExitWatch: () => undefined
      }
      this.standby = entry
      entry.disposeExitWatch = created.child.onExit(() => {
        if (this.standby === entry) {
          this.standby = null
          try {
            entry.controlPort.close()
          } catch {
            // Ignore cleanup errors for dead standby port.
          }
          try {
            entry.childPort.close()
          } catch {
            // Ignore cleanup errors for dead standby port.
          }
        }
      })
    } catch {
      // Best-effort standby warmup; isolated activation falls back to direct fork.
    }
  }

  spawn(options: {
    artifactPath: string
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
    tier?: PluginRuntimeTier
  }): PluginRuntimeSpawnResult {
    if (options.tier === 'official-shared' && this.officialSharedHostEnabled && !this.disposed) {
      return this.spawnOfficialSharedSlot(options.artifactPath, options.resourceLimits)
    }

    // Tier-1 Isolated path: 100% dedicated OS process & 128 MB cap per untrusted plugin.
    const claimed = this.claimStandby(options.artifactPath, options.resourceLimits)
    if (claimed) {
      this.scheduleStandbyReplenish(options.artifactPath, options.resourceLimits)
      return claimed
    }

    const fresh = this.spawnFreshIsolated(options.artifactPath, options.resourceLimits)
    if (this.standbyPoolEnabled && !this.disposed) {
      this.scheduleStandbyReplenish(options.artifactPath, options.resourceLimits)
    }
    return fresh
  }

  dispose(): void {
    this.disposed = true
    this.standbyReplenishScheduled = false
    this.discardStandby()
    const shared = this.officialHost
    this.officialHost = null
    shared?.hardKill()
  }

  private spawnFreshIsolated(
    artifactPath: string,
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
  ): {
    child: ElectronPluginRuntimeChild
    controlPort: ElectronPluginRuntimeControlPort
    childPort: MessagePortMain
  } {
    const channel = new MessageChannelMain()
    let child: UtilityProcess
    try {
      child = utilityProcess.fork(
        artifactPath,
        [],
        createElectronPluginRuntimeForkOptions(resourceLimits)
      )
    } catch (error) {
      channel.port1.close()
      channel.port2.close()
      throw error
    }

    try {
      const childAdapter = new ElectronPluginRuntimeChild(child)
      const controlPort = new ElectronPluginRuntimeControlPort(channel.port1)
      return {
        child: childAdapter,
        controlPort,
        childPort: channel.port2
      }
    } catch (error) {
      try {
        child.kill()
      } catch {
        // The failed factory result cannot expose a termination barrier to its caller.
      }
      channel.port1.close()
      channel.port2.close()
      throw error
    }
  }

  private claimStandby(
    artifactPath: string,
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
  ): PluginRuntimeSpawnResult | null {
    const entry = this.standby
    if (!entry) return null
    if (
      entry.child.isExited ||
      entry.artifactPath !== artifactPath ||
      entry.maxOldSpaceMb !== resourceLimits.maxOldSpaceMb
    ) {
      return null
    }
    this.standby = null
    entry.disposeExitWatch()
    return {
      child: entry.child,
      controlPort: entry.controlPort,
      childPort: entry.childPort
    }
  }

  private scheduleStandbyReplenish(
    artifactPath: string,
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
  ): void {
    if (
      this.disposed ||
      !this.standbyPoolEnabled ||
      this.standby ||
      this.standbyReplenishScheduled
    ) {
      return
    }
    this.standbyReplenishScheduled = true
    const handle = setImmediate(() => {
      this.standbyReplenishScheduled = false
      if (!this.disposed && !this.standby) {
        this.warmStandby(artifactPath, resourceLimits)
      }
    })
    handle.unref?.()
  }

  private discardStandby(): void {
    const entry = this.standby
    if (!entry) return
    this.standby = null
    entry.disposeExitWatch()
    try {
      entry.controlPort.close()
    } catch {
      // Ignore port close failure on standby teardown.
    }
    try {
      entry.childPort.close()
    } catch {
      // Ignore port close failure on standby teardown.
    }
    void entry.child.forceKill()
  }

  private ensureOfficialSharedHost(
    artifactPath: string,
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
  ): OfficialSharedHostProcess {
    if (
      this.officialHost &&
      !this.officialHost.isExited &&
      this.officialHost.artifactPath === artifactPath
    ) {
      return this.officialHost
    }
    const previous = this.officialHost
    this.officialHost = null
    previous?.gracefulShutdown()

    const child = utilityProcess.fork(
      artifactPath,
      [PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG],
      createElectronOfficialHostForkOptions(resourceLimits)
    )
    try {
      const host = new OfficialSharedHostProcess(
        artifactPath,
        child,
        this.slotForceKillGraceMs,
        this.officialHostIdleMs,
        (exitedHost) => {
          if (this.officialHost === exitedHost) {
            this.officialHost = null
          }
        }
      )
      this.officialHost = host
      return host
    } catch (error) {
      try {
        child.kill()
      } catch {
        // Ignore rollback kill errors.
      }
      throw error
    }
  }

  private spawnOfficialSharedSlot(
    artifactPath: string,
    resourceLimits: Readonly<PluginRuntimeHostResourceLimits>
  ): PluginRuntimeSpawnResult {
    const host = this.ensureOfficialSharedHost(artifactPath, resourceLimits)
    const channel = new MessageChannelMain()
    try {
      this.officialSlotSequence += 1
      const slotId = `official-slot-${this.officialSlotSequence}`
      const slotChild = host.createSlot(slotId)
      const controlPort = new ElectronPluginRuntimeControlPort(channel.port1)
      return {
        child: slotChild,
        controlPort,
        childPort: channel.port2
      }
    } catch (error) {
      channel.port1.close()
      channel.port2.close()
      throw error
    }
  }
}
