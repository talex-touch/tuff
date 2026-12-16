import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  class MockPort {
    started = false
    closed = false
    readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()
    readonly posted: Array<{ message: unknown; transfer?: unknown[] }> = []

    on(event: string, listener: (...args: unknown[]) => void) {
      const listeners = this.listeners.get(event) ?? new Set()
      listeners.add(listener)
      this.listeners.set(event, listeners)
      return this
    }

    off(event: string, listener: (...args: unknown[]) => void) {
      this.listeners.get(event)?.delete(listener)
      return this
    }

    emit(event: string, ...args: unknown[]) {
      for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
    }

    postMessage(message: unknown, transfer?: unknown[]) {
      this.posted.push({ message, transfer })
    }

    start() {
      this.started = true
    }

    close() {
      this.closed = true
    }
  }

  class MockUtilityProcess {
    pid: number | undefined
    killCalls = 0
    readonly posted: Array<{ message: unknown; transfer?: unknown[] }> = []
    readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()

    constructor(pid?: number) {
      this.pid = pid
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      const listeners = this.listeners.get(event) ?? new Set()
      listeners.add(listener)
      this.listeners.set(event, listeners)
      return this
    }

    off(event: string, listener: (...args: unknown[]) => void) {
      this.listeners.get(event)?.delete(listener)
      return this
    }

    emit(event: string, ...args: unknown[]) {
      for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
    }

    postMessage(message: unknown, transfer?: unknown[]) {
      this.posted.push({ message, transfer })
    }

    kill() {
      this.killCalls += 1
      return true
    }
  }

  const channels: Array<{ port1: MockPort; port2: MockPort }> = []
  const MessageChannelMain = vi.fn(function MessageChannelMain() {
    const channel = { port1: new MockPort(), port2: new MockPort() }
    channels.push(channel)
    return channel
  })
  const fork = vi.fn()
  return { MockPort, MockUtilityProcess, MessageChannelMain, channels, fork }
})

vi.mock('electron', () => ({
  MessageChannelMain: electron.MessageChannelMain,
  utilityProcess: { fork: electron.fork }
}))

import {
  PLUGIN_HOST_OFFICIAL_HOST_SHUTDOWN,
  PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG,
  PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
  PLUGIN_HOST_OFFICIAL_SLOT_FORCE_KILL,
  PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF
} from './plugin-host-bootstrap'
import {
  ElectronPluginRuntimeProcessFactory,
  PLUGIN_OFFICIAL_RUNTIME_SERVICE_NAME,
  PLUGIN_RUNTIME_SERVICE_NAME
} from './plugin-runtime-electron-process'
import { DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS } from './plugin-runtime-host'

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  electron.channels.length = 0
})

describe('Tiered ElectronPluginRuntimeProcessFactory', () => {
  it('keeps zero forks at construction, reuses pre-warmed isolated standby without sharing OS processes, and disposes cleanly', async () => {
    let nextPid = 5000
    const spawnedChildren: InstanceType<typeof electron.MockUtilityProcess>[] = []
    electron.fork.mockImplementation(() => {
      const child = new electron.MockUtilityProcess(++nextPid)
      spawnedChildren.push(child)
      return child
    })

    const factory = new ElectronPluginRuntimeProcessFactory({
      standbyPool: true,
      officialSharedHost: true
    })

    // Zero forks at boot/construction
    expect(electron.fork).not.toHaveBeenCalled()

    // First isolated plugin spawns directly and schedules 1 blank standby asynchronously
    const first = factory.spawn({
      artifactPath: '/built/plugin-host.js',
      resourceLimits: DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS,
      tier: 'isolated'
    })
    expect(electron.fork).toHaveBeenCalledTimes(1)
    expect(electron.fork).toHaveBeenLastCalledWith(
      '/built/plugin-host.js',
      [],
      expect.objectContaining({
        serviceName: PLUGIN_RUNTIME_SERVICE_NAME,
        execArgv: ['--max-old-space-size=128']
      })
    )

    // Let setImmediate replenish the single blank standby
    await new Promise((resolve) => setImmediate(resolve))
    expect(electron.fork).toHaveBeenCalledTimes(2)
    const standbyPid = spawnedChildren[1].pid

    // Second isolated plugin claims the pre-warmed standby with ZERO new synchronous fork!
    const second = factory.spawn({
      artifactPath: '/built/plugin-host.js',
      resourceLimits: DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS,
      tier: 'isolated'
    })
    expect(electron.fork).toHaveBeenCalledTimes(2)
    expect(second.child.processId).toBe(standbyPid)
    // 100% OS process isolation: first and second untrusted plugins have distinct PIDs
    expect(second.child.processId).not.toBe(first.child.processId)

    // Replenish schedules 1 new blank standby
    await new Promise((resolve) => setImmediate(resolve))
    expect(electron.fork).toHaveBeenCalledTimes(3)

    // Dispose kills the waiting blank standby cleanly without affecting claimed children
    factory.dispose()
    expect(spawnedChildren[2].killCalls).toBe(1)
    expect(spawnedChildren[0].killCalls).toBe(0)
    expect(spawnedChildren[1].killCalls).toBe(0)
  })

  it('multiplexes verified official plugins onto one shared host process with isolated slot teardown', async () => {
    vi.useFakeTimers()
    const sharedChild = new electron.MockUtilityProcess(9001)
    electron.fork.mockReturnValue(sharedChild)

    const factory = new ElectronPluginRuntimeProcessFactory({
      standbyPool: false,
      officialSharedHost: true,
      slotForceKillGraceMs: 250,
      officialHostIdleMs: 1_000
    })

    const slotA = factory.spawn({
      artifactPath: '/built/plugin-host.js',
      resourceLimits: DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS,
      tier: 'official-shared'
    })
    const slotB = factory.spawn({
      artifactPath: '/built/plugin-host.js',
      resourceLimits: DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS,
      tier: 'official-shared'
    })

    // Only 1 OS utilityProcess forked for both verified official plugins!
    expect(electron.fork).toHaveBeenCalledTimes(1)
    expect(electron.fork).toHaveBeenCalledWith(
      '/built/plugin-host.js',
      [PLUGIN_HOST_OFFICIAL_MULTIPLEX_FLAG],
      expect.objectContaining({
        serviceName: PLUGIN_OFFICIAL_RUNTIME_SERVICE_NAME,
        execArgv: ['--max-old-space-size=256']
      })
    )
    expect(slotA.child.processId).toBe(9001)
    expect(slotB.child.processId).toBe(9001)

    await slotA.child.transferControlPort(slotA.childPort)
    await slotB.child.transferControlPort(slotB.childPort)
    expect(sharedChild.posted).toHaveLength(2)
    expect(sharedChild.posted[0]).toEqual({
      message: { type: PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF, slotId: 'official-slot-1' },
      transfer: [electron.channels[0].port2]
    })
    expect(sharedChild.posted[1]).toEqual({
      message: { type: PLUGIN_HOST_OFFICIAL_SLOT_HANDOFF, slotId: 'official-slot-2' },
      transfer: [electron.channels[1].port2]
    })

    const exitA = vi.fn()
    const exitB = vi.fn()
    slotA.child.onExit(exitA)
    slotB.child.onExit(exitB)

    // Force-killing slot A only tears down slot A and leaves slot B & shared host alive
    await slotA.child.forceKill()
    expect(sharedChild.posted[2]).toEqual({
      message: { type: PLUGIN_HOST_OFFICIAL_SLOT_FORCE_KILL, slotId: 'official-slot-1' },
      transfer: undefined
    })
    expect(sharedChild.killCalls).toBe(0)

    sharedChild.emit('message', {
      type: PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
      slotId: 'official-slot-1'
    })
    expect(exitA).toHaveBeenCalledTimes(1)
    expect(exitB).not.toHaveBeenCalled()
    expect(sharedChild.killCalls).toBe(0)

    // When last slot exits, shared host schedules idle shutdown and reaps cleanly
    sharedChild.emit('message', {
      type: PLUGIN_HOST_OFFICIAL_SLOT_EXITED,
      slotId: 'official-slot-2'
    })
    expect(exitB).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(sharedChild.posted.at(-1)?.message).toEqual({
      type: PLUGIN_HOST_OFFICIAL_HOST_SHUTDOWN
    })

    sharedChild.emit('exit', 0)
    factory.dispose()
  })

  it('escalates stuck official slot forceKill to hard shared process kill and propagates crash to all slots', async () => {
    vi.useFakeTimers()
    const sharedChild = new electron.MockUtilityProcess(9002)
    electron.fork.mockReturnValue(sharedChild)

    const factory = new ElectronPluginRuntimeProcessFactory({
      standbyPool: false,
      officialSharedHost: true,
      slotForceKillGraceMs: 200,
      officialHostIdleMs: 0
    })

    const slotA = factory.spawn({
      artifactPath: '/built/plugin-host.js',
      resourceLimits: DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS,
      tier: 'official-shared'
    })
    const slotB = factory.spawn({
      artifactPath: '/built/plugin-host.js',
      resourceLimits: DEFAULT_PLUGIN_RUNTIME_HOST_LIMITS,
      tier: 'official-shared'
    })
    await slotA.child.transferControlPort(slotA.childPort)
    await slotB.child.transferControlPort(slotB.childPort)

    const exitA = vi.fn()
    const exitB = vi.fn()
    slotA.child.onExit(exitA)
    slotB.child.onExit(exitB)

    // Slot A hangs and ignores slot force-kill
    await slotA.child.forceKill()
    expect(sharedChild.killCalls).toBe(0)

    await vi.advanceTimersByTimeAsync(200)
    expect(sharedChild.killCalls).toBe(1)

    // OS exit propagates termination barrier to all active slots
    sharedChild.emit('exit', 1)
    expect(exitA).toHaveBeenCalledTimes(1)
    expect(exitB).toHaveBeenCalledTimes(1)
    factory.dispose()
  })
})
