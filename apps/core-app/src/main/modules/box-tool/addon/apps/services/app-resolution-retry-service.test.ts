import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../observability', () => ({
  operationalErrorService: {
    report: vi.fn(() => ({ id: 'err-report-1' }))
  }
}))

import {
  APP_RESOLUTION_DEAD_LETTER_MAX_SWEEPS,
  APP_RESOLUTION_DEAD_LETTER_SWEEP_INTERVAL_MS,
  APP_RESOLUTION_RETRY_DELAYS_MS,
  AppResolutionRetryService
} from './app-resolution-retry-service'

describe('AppResolutionRetryService', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('progresses failures through bounded retries into dead-letter sweeps and cleans timers', async () => {
    vi.useFakeTimers()
    const processAppPath = vi.fn(async (_appPath: string, options: { scheduleRetry?: boolean }) => {
      if (options.scheduleRetry !== false) {
        service.handleFailure('/Applications/Broken.app', new Error('still busy'))
      }
      return { success: false }
    })
    const publishRecoveredApp = vi.fn(async () => undefined)
    const service = new AppResolutionRetryService({
      isShuttingDown: () => false,
      processAppPath,
      publishRecoveredApp,
      logApp: () => undefined
    })

    service.handleFailure('/Applications/Broken.app', new Error('transient'))
    expect(service.retries.size).toBe(1)

    for (const delayMs of APP_RESOLUTION_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delayMs)
    }

    expect(service.retries.size).toBe(0)
    expect(service.deadLetters.has('/Applications/Broken.app')).toBe(true)
    expect(service.sweepTimer).not.toBeNull()

    for (let i = 0; i <= APP_RESOLUTION_DEAD_LETTER_MAX_SWEEPS; i += 1) {
      await vi.advanceTimersByTimeAsync(APP_RESOLUTION_DEAD_LETTER_SWEEP_INTERVAL_MS)
    }

    expect(service.deadLetters.size).toBe(0)
    expect(service.sweepTimer).toBeNull()
    expect(publishRecoveredApp).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('publishes recovered apps and forgets failure state', async () => {
    vi.useFakeTimers()
    const appInfo = { name: 'Recovered', path: '/Applications/Recovered.app' } as never
    const service = new AppResolutionRetryService({
      isShuttingDown: () => false,
      processAppPath: vi.fn(async () => ({ success: true, appInfo })),
      publishRecoveredApp: vi.fn(async () => {
        service.forgetFailure('/Applications/Recovered.app')
      }),
      logApp: () => undefined
    })

    service.handleFailure('/Applications/Recovered.app', new Error('temporary'))
    await vi.advanceTimersByTimeAsync(APP_RESOLUTION_RETRY_DELAYS_MS[0])

    expect(service.retries.size).toBe(0)
    expect(service.deadLetters.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
