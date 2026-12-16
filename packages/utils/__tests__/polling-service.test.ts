import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_POLLING_TASK_TIMEOUT_MS, PollingService } from '../common/utils/polling'

type PollingServiceTestAccess = {
  stop: (reason?: string) => void
  unregister: (id: string) => void
  clearGlobalPressure: (reason: string) => void
  tasks: Map<string, unknown>
  laneStates: Map<string, { queue: unknown[]; inFlight: number; pendingByDedupe: Map<string, unknown> }>
  taskStats: Map<string, Record<string, number>>
  taskInFlightCount: Map<string, number>
  activeTasks: Map<string, unknown>
  pressureStates: Map<string, unknown>
}

function getService(): PollingServiceTestAccess {
  return PollingService.getInstance() as unknown as PollingServiceTestAccess
}

function resetServiceState(): void {
  const service = getService()
  service.stop('test reset')
  for (const key of Array.from(service.tasks.keys())) {
    service.unregister(key)
  }
  for (const reason of Array.from(service.pressureStates.keys())) {
    service.clearGlobalPressure(reason)
  }
  for (const state of service.laneStates.values()) {
    state.queue.length = 0
    state.inFlight = 0
    state.pendingByDedupe.clear()
  }
  service.taskInFlightCount.clear()
  service.activeTasks.clear()
}

describe('PollingService lanes and backpressure', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetServiceState()
  })

  afterEach(() => {
    resetServiceState()
    vi.useRealTimers()
  })

  it('keeps realtime lane running while io lane has slow tasks', async () => {
    const service = PollingService.getInstance()
    let ioRuns = 0
    let realtimeRuns = 0

    service.register(
      'test.io.slow',
      async () => {
        ioRuns += 1
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 80)
        })
      },
      {
        interval: 10,
        unit: 'milliseconds',
        runImmediately: true,
        lane: 'io',
        maxInFlight: 1
      }
    )

    service.register(
      'test.realtime.fast',
      () => {
        realtimeRuns += 1
      },
      {
        interval: 10,
        unit: 'milliseconds',
        runImmediately: true,
        lane: 'realtime',
        maxInFlight: 1
      }
    )

    service.start()
    await vi.advanceTimersByTimeAsync(220)

    expect(ioRuns).toBeGreaterThan(0)
    expect(realtimeRuns).toBeGreaterThan(5)
  })

  it('applies latest_wins backpressure and records dropped executions', async () => {
    const service = PollingService.getInstance()
    let runs = 0

    service.register(
      'test.latest.wins',
      async () => {
        runs += 1
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 70)
        })
      },
      {
        interval: 10,
        unit: 'milliseconds',
        runImmediately: true,
        lane: 'critical',
        backpressure: 'latest_wins',
        dedupeKey: 'same-key',
        maxInFlight: 1
      }
    )

    service.start()
    await vi.advanceTimersByTimeAsync(260)

    const diagnostics = service.getDiagnostics()
    const task = diagnostics.recentTasks.find((item) => item.id === 'test.latest.wins')

    expect(runs).toBeLessThan(6)
    expect(task).toBeTruthy()
    expect((task?.droppedCount ?? 0) + (task?.coalescedCount ?? 0)).toBeGreaterThan(0)
  })

  it('keeps default registration on serial lane', async () => {
    const service = PollingService.getInstance()
    let runs = 0

    service.register(
      'test.serial.default',
      () => {
        runs += 1
      },
      {
        interval: 20,
        unit: 'milliseconds',
        runImmediately: true
      }
    )

    service.start()
    await vi.advanceTimersByTimeAsync(80)

    const diagnostics = service.getDiagnostics()
    const task = diagnostics.recentTasks.find((item) => item.id === 'test.serial.default')

    expect(runs).toBeGreaterThan(0)
    expect(task?.lane).toBe('serial')
  })

  it('applies global pressure multipliers and expires them from diagnostics', async () => {
    const service = PollingService.getInstance()
    let runs = 0

    service.register(
      'test.pressure.interval',
      () => {
        runs += 1
      },
      {
        interval: 10,
        unit: 'milliseconds',
        runImmediately: true,
        lane: 'io'
      }
    )

    service.setGlobalPressure({
      reason: 'unit-test-pressure',
      until: Date.now() + 45,
      laneMultipliers: { io: 5 },
      concurrencyCaps: { io: 1 }
    })

    service.start()
    await vi.advanceTimersByTimeAsync(35)

    expect(runs).toBe(1)
    expect(service.getDiagnostics().pressures).toEqual([
      expect.objectContaining({
        reason: 'unit-test-pressure',
        laneMultipliers: { io: 5 },
        concurrencyCaps: { io: 1 }
      })
    ])

    await vi.advanceTimersByTimeAsync(25)

    expect(runs).toBeGreaterThan(1)
    expect(service.getDiagnostics().pressures).toEqual([])
  })

  it('caps lane concurrency while pressure is active', async () => {
    const service = PollingService.getInstance()
    let peakInFlight = 0
    let currentInFlight = 0

    for (let index = 0; index < 3; index += 1) {
      service.register(
        `test.pressure.concurrent.${index}`,
        async () => {
          currentInFlight += 1
          peakInFlight = Math.max(peakInFlight, currentInFlight)
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 50)
          })
          currentInFlight -= 1
        },
        {
          interval: 10,
          unit: 'milliseconds',
          runImmediately: true,
          lane: 'io'
        }
      )
    }

    service.setGlobalPressure({
      reason: 'unit-test-concurrency-cap',
      until: Date.now() + 100,
      concurrencyCaps: { io: 1 }
    })
    service.start()

    await vi.advanceTimersByTimeAsync(25)
    expect(peakInFlight).toBe(1)

    service.clearGlobalPressure('unit-test-concurrency-cap')
    await vi.advanceTimersByTimeAsync(60)
    expect(peakInFlight).toBeGreaterThan(1)
  })
})

describe('polling task default timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetServiceState()
  })

  afterEach(() => {
    resetServiceState()
    vi.useRealTimers()
  })

  function registeredTimeout(id: string): number | undefined {
    const task = getService().tasks.get(id) as { timeoutMs?: number } | undefined
    return task?.timeoutMs
  }

  it('applies the default bound when timeoutMs is omitted', () => {
    PollingService.getInstance().register('test.timeout.default', () => {}, {
      interval: 10,
      unit: 'milliseconds',
    })

    // Asserted against a literal, not against the imported constant: comparing
    // the two would have been vacuous, since an omitted timeout used to store
    // `undefined` and the constant would be `undefined` too on any build that
    // lacks it.
    expect(DEFAULT_POLLING_TASK_TIMEOUT_MS).toBe(30_000)
    expect(registeredTimeout('test.timeout.default')).toBe(30_000)
  })

  it('treats null as an explicit opt-out', () => {
    PollingService.getInstance().register('test.timeout.null', () => {}, {
      interval: 10,
      unit: 'milliseconds',
      timeoutMs: null,
    })

    expect(registeredTimeout('test.timeout.null')).toBeUndefined()
  })

  it('treats a non-positive timeout as an opt-out rather than a 1ms budget', () => {
    PollingService.getInstance().register('test.timeout.zero', () => {}, {
      interval: 10,
      unit: 'milliseconds',
      timeoutMs: 0,
    })

    expect(registeredTimeout('test.timeout.zero')).toBeUndefined()
  })

  it('keeps an explicit positive timeout', () => {
    PollingService.getInstance().register('test.timeout.explicit', () => {}, {
      interval: 10,
      unit: 'milliseconds',
      timeoutMs: 2500,
    })

    expect(registeredTimeout('test.timeout.explicit')).toBe(2500)
  })

  it('releases the lane slot for a task that overruns the default bound', async () => {
    const service = PollingService.getInstance()
    let blockerRuns = 0
    let followerRuns = 0

    // Both land on the `serial` lane (concurrency 1) by default -- the exact
    // shape that let temp-file.cleanup park 12 tasks behind it.
    service.register(
      'test.timeout.blocker',
      async () => {
        blockerRuns += 1
        await new Promise<void>((resolve) => {
          setTimeout(resolve, DEFAULT_POLLING_TASK_TIMEOUT_MS * 3)
        })
      },
      { interval: 10, unit: 'milliseconds', runImmediately: true },
    )
    service.register('test.timeout.follower', () => {
      followerRuns += 1
    }, { interval: 10, unit: 'milliseconds', runImmediately: true })

    service.start()

    await vi.advanceTimersByTimeAsync(50)
    expect(blockerRuns).toBe(1)
    expect(followerRuns).toBe(0)

    await vi.advanceTimersByTimeAsync(DEFAULT_POLLING_TASK_TIMEOUT_MS)
    expect(followerRuns).toBeGreaterThan(0)
    expect(getService().taskStats.get('test.timeout.blocker')?.timeoutCount).toBe(1)
  })
})

describe('PollingService pausedLanes idle budget', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetServiceState()
  })

  afterEach(() => {
    resetServiceState()
    vi.useRealTimers()
  })

  it('pauses only specified lanes while leaving unpaused lanes active, and drops to 0 armed timers when all lanes are paused', async () => {
    const service = PollingService.getInstance()
    let maintenanceRuns = 0
    let realtimeRuns = 0

    service.register('test.idle.maintenance', () => {
      maintenanceRuns += 1
    }, {
      interval: 100,
      unit: 'milliseconds',
      lane: 'maintenance',
    })

    service.register('test.idle.realtime', () => {
      realtimeRuns += 1
    }, {
      interval: 100,
      unit: 'milliseconds',
      lane: 'realtime',
    })

    service.start()
    await vi.advanceTimersByTimeAsync(250)
    expect(maintenanceRuns).toBe(2)
    expect(realtimeRuns).toBe(2)

    // Background-hidden pauses maintenance lane only.
    service.setGlobalPressure({
      reason: 'idle-budget:background-hidden',
      pausedLanes: ['maintenance'],
    })

    await vi.advanceTimersByTimeAsync(500)
    expect(maintenanceRuns).toBe(2)
    expect(realtimeRuns).toBe(7)

    // System-suspended pauses all non-critical lanes -> 0 armed timers.
    service.setGlobalPressure({
      reason: 'idle-budget:system-suspended',
      pausedLanes: ['realtime', 'io', 'maintenance', 'serial'],
    })
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(maintenanceRuns).toBe(2)
    expect(realtimeRuns).toBe(7)

    // Clearing only system-suspended resumes realtime without burst while keeping maintenance paused.
    service.clearGlobalPressure('idle-budget:system-suspended')
    expect(realtimeRuns).toBe(7)
    expect(maintenanceRuns).toBe(2)

    await vi.advanceTimersByTimeAsync(250)
    expect(realtimeRuns).toBe(9)
    expect(maintenanceRuns).toBe(2)

    // Clearing background-hidden resumes maintenance smoothly without a catch-up burst.
    service.clearGlobalPressure('idle-budget:background-hidden')
    expect(maintenanceRuns).toBe(2)

    await vi.advanceTimersByTimeAsync(150)
    expect(maintenanceRuns).toBe(3)
    expect(service.getDiagnostics().pressures).toEqual([])
  })

  it('automatically resumes paused lanes when a timed pressure expires', async () => {
    const service = PollingService.getInstance()
    let runs = 0

    service.register('test.idle.timed', () => {
      runs += 1
    }, {
      interval: 100,
      unit: 'milliseconds',
      lane: 'maintenance',
    })

    service.start()
    service.setGlobalPressure({
      reason: 'idle-budget:timed',
      until: Date.now() + 500,
      pausedLanes: ['maintenance'],
    })

    await vi.advanceTimersByTimeAsync(450)
    expect(runs).toBe(0)

    await vi.advanceTimersByTimeAsync(200)
    expect(runs).toBe(1)
  })
})

describe('PollingService Electron quit listener guard', () => {
  beforeEach(() => {
    resetServiceState()
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).electron
    resetServiceState()
    vi.restoreAllMocks()
  })

  it('does not require("electron") in plain Node runtimes where process.versions.electron is absent', async () => {
    const moduleBuiltin = await import('node:module')
    const ModuleInternal = moduleBuiltin.default as unknown as {
      _load: (...args: unknown[]) => unknown
    }
    const loadSpy = vi.spyOn(ModuleInternal, '_load')

    expect(process.versions.electron).toBeUndefined()

    const service = PollingService.getInstance()
    service.start()

    const electronRequests = loadSpy.mock.calls.filter(([request]) => request === 'electron')
    expect(electronRequests).toEqual([])
  })

  it('attaches and cleans up before-quit listener when globalThis.electron.app is provided', () => {
    const on = vi.fn()
    const removeListener = vi.fn()
    ;(globalThis as Record<string, unknown>).electron = {
      app: { on, removeListener },
    }

    const service = PollingService.getInstance()
    service.start()

    expect(on).toHaveBeenCalledTimes(1)
    expect(on).toHaveBeenCalledWith('before-quit', expect.any(Function))

    const quitHandler = on.mock.calls[0]?.[1]
    service.stop('test stop')

    expect(removeListener).toHaveBeenCalledTimes(1)
    expect(removeListener).toHaveBeenCalledWith('before-quit', quitHandler)
  })

  it('resolves require("electron") when process.versions.electron is present', async () => {
    const on = vi.fn()
    const removeListener = vi.fn()
    const originalVersions = Object.getOwnPropertyDescriptor(process, 'versions')
    const moduleBuiltin = await import('node:module')
    const ModuleInternal = moduleBuiltin.default as unknown as {
      _load: (...args: unknown[]) => unknown
    }
    const originalLoad = ModuleInternal._load
    const loadSpy = vi.spyOn(ModuleInternal, '_load').mockImplementation((...args) => {
      if (args[0] === 'electron') {
        return { app: { on, removeListener } }
      }
      return originalLoad.apply(ModuleInternal, args)
    })

    Object.defineProperty(process, 'versions', {
      configurable: true,
      value: { ...process.versions, electron: '43.8.13' },
    })

    try {
      const service = PollingService.getInstance()
      service.start()

      const electronRequests = loadSpy.mock.calls.filter(([request]) => request === 'electron')
      expect(electronRequests).toHaveLength(1)
      expect(on).toHaveBeenCalledTimes(1)
      expect(on).toHaveBeenCalledWith('before-quit', expect.any(Function))

      const quitHandler = on.mock.calls[0]?.[1]
      service.stop('test stop')

      expect(removeListener).toHaveBeenCalledTimes(1)
      expect(removeListener).toHaveBeenCalledWith('before-quit', quitHandler)
    } finally {
      if (originalVersions) {
        Object.defineProperty(process, 'versions', originalVersions)
      }
    }
  })
})
