import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getMainConfig: vi.fn(() => ({ beginner: { init: true } })),
  setGlobalPressure: vi.fn(),
  clearGlobalPressure: vi.fn(),
  show: vi.fn(),
  hide: vi.fn(),
  shrink: vi.fn(),
  expand: vi.fn(),
  attachUIView: vi.fn(),
  detachUIView: vi.fn(),
  mainRuntime: null as null | {
    app: {
      window: {
        window: {
          isDestroyed: () => boolean
          show: () => void
          focus: () => void
        }
      }
    }
  },
  currentWindow: null as null | {
    window: {
      isDestroyed: () => boolean
      isVisible: () => boolean
    }
  },
  on: vi.fn(),
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    child: vi.fn(() => ({
      warn: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      success: vi.fn()
    }))
  }
}))

vi.mock('@talex-touch/utils/common/utils/polling', () => ({
  PollingService: {
    getInstance: () => ({
      setGlobalPressure: mocks.setGlobalPressure,
      clearGlobalPressure: mocks.clearGlobalPressure
    })
  }
}))

vi.mock('../../../core/eventbus/touch-event', () => ({
  TalexEvents: {
    PROVIDER_DEACTIVATED: 'provider-deactivated'
  },
  touchEventBus: {
    on: mocks.on
  }
}))

vi.mock('../../../core/runtime-accessor', () => ({
  maybeGetRegisteredMainRuntime: vi.fn(() => mocks.mainRuntime)
}))

vi.mock('../../../utils/logger', () => ({
  createLogger: vi.fn(() => mocks.logger)
}))

vi.mock('../../storage', () => ({
  getMainConfig: mocks.getMainConfig,
  OnboardingGateError: class OnboardingGateError extends Error {
    constructor(
      readonly decision: {
        state: 'blocked' | 'degraded'
        reason: string
        recoverable: boolean
      }
    ) {
      super(decision.reason)
    }
  },
  onboardingGate: {
    evaluate: vi.fn(() => ({ state: 'allowed' }))
  }
}))

vi.mock('../search-engine/search-core', () => ({
  SearchEngineCore: class SearchEngineCore {
    static getInstance() {
      return {
        search: vi.fn()
      }
    }
  }
}))

vi.mock('../search-engine/search-logger', () => ({
  searchLogger: {
    isEnabled: vi.fn(() => false),
    logSearchPhase: vi.fn()
  }
}))

vi.mock('./window', () => ({
  windowManager: {
    create: vi.fn(),
    show: mocks.show,
    hide: mocks.hide,
    shrink: mocks.shrink,
    expand: mocks.expand,
    attachUIView: mocks.attachUIView,
    detachUIView: mocks.detachUIView,
    get current() {
      return mocks.currentWindow
    }
  }
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: vi.fn(() => ({
    sendTo: vi.fn()
  }))
}))

describe('CoreBoxManager polling pressure', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-10T00:00:00.000Z'))
    vi.resetModules()
    vi.clearAllMocks()
    mocks.getMainConfig.mockReturnValue({ beginner: { init: true } })
    mocks.mainRuntime = null
    mocks.currentWindow = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('applies temporary polling pressure while CoreBox is visible', async () => {
    const { coreBoxManager } = await import('./manager')

    coreBoxManager.trigger(true)

    expect(mocks.setGlobalPressure).toHaveBeenCalledWith({
      reason: 'corebox-active',
      until: Date.now() + 30_000,
      laneMultipliers: {
        realtime: 2,
        io: 4,
        maintenance: 8,
        serial: 6
      },
      concurrencyCaps: {
        realtime: 1,
        io: 1,
        maintenance: 1,
        serial: 1
      }
    })
    expect(mocks.show).toHaveBeenCalledWith(false, undefined, undefined)
  })

  it('clears polling pressure when CoreBox hides', async () => {
    const { coreBoxManager } = await import('./manager')
    coreBoxManager.trigger(true)
    await vi.advanceTimersByTimeAsync(250)

    coreBoxManager.trigger(false)

    expect(mocks.clearGlobalPressure).toHaveBeenCalledWith('corebox-active')
    expect(mocks.hide).toHaveBeenCalledWith({ immediate: false })
  })

  it('passes immediate hide option to WindowManager', async () => {
    const { coreBoxManager } = await import('./manager')

    coreBoxManager.trigger(false, { immediate: true })

    expect(mocks.hide).toHaveBeenCalledWith({ immediate: true })
  })

  it('surfaces onboarding admission failures through a live main window', async () => {
    const show = vi.fn()
    const focus = vi.fn()
    mocks.mainRuntime = {
      app: {
        window: {
          window: {
            isDestroyed: () => false,
            show,
            focus
          }
        }
      }
    }
    const { coreBoxManager } = await import('./manager')

    coreBoxManager.routeAdmissionFailure({
      state: 'blocked',
      reason: 'onboarding-incomplete',
      recoverable: true
    })

    expect(show).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('does not touch a destroyed main window while surfacing admission failure', async () => {
    const show = vi.fn()
    const focus = vi.fn()
    mocks.mainRuntime = {
      app: {
        window: {
          window: {
            isDestroyed: () => true,
            show,
            focus
          }
        }
      }
    }
    const { coreBoxManager } = await import('./manager')

    coreBoxManager.routeAdmissionFailure({
      state: 'blocked',
      reason: 'onboarding-incomplete',
      recoverable: true
    })

    expect(show).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  })

  it('retries showing when manager state is visible but the native window is hidden', async () => {
    const { coreBoxManager } = await import('./manager')
    coreBoxManager.trigger(true)
    mocks.show.mockClear()
    mocks.currentWindow = {
      window: {
        isDestroyed: () => false,
        isVisible: () => false
      }
    }

    coreBoxManager.trigger(true)

    expect(mocks.show).toHaveBeenCalledWith(false, undefined, undefined)
  })

  it('rolls back UI mode cleanly if attachUIView rejects during enterUIMode', async () => {
    mocks.attachUIView.mockRejectedValueOnce(new Error('attach failed'))
    const { coreBoxManager } = await import('./manager')

    coreBoxManager.enterUIMode('file:///plugins/clipboard-history/index.html', {
      name: 'clipboard-history'
    } as never)
    expect(coreBoxManager.isUIMode).toBe(true)

    await Promise.resolve()
    await Promise.resolve()

    expect(coreBoxManager.isUIMode).toBe(false)
    expect(mocks.detachUIView).toHaveBeenCalledTimes(1)
    expect(mocks.shrink).toHaveBeenCalledTimes(1)
  })
})
