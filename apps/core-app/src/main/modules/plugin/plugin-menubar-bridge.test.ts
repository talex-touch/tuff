import type { Mock } from 'vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatHostTickerText,
  PluginMenuBarBridge,
  type PluginMenuBarTrayHandle
} from './plugin-menubar-bridge'

vi.mock('electron', () => ({
  app: { isReady: () => false },
  nativeImage: { createEmpty: () => ({}) },
  Tray: vi.fn()
}))

function createMockTray(): PluginMenuBarTrayHandle & {
  setTitle: Mock<(title: string) => void>
  setToolTip: Mock<(tooltip: string) => void>
  destroy: Mock<() => void>
} {
  return {
    setTitle: vi.fn<(title: string) => void>(),
    setToolTip: vi.fn<(tooltip: string) => void>(),
    destroy: vi.fn<() => void>()
  }
}

describe('PluginMenuBarBridge', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('formats countdown, elapsed, and totp-period host tickers', () => {
    expect(
      formatHostTickerText(
        {
          kind: 'countdown',
          targetEpochMs: 10_000 + 125_000,
          format: 'mm:ss',
          label: 'Focus'
        },
        10_000
      )
    ).toBe('Focus 02:05')

    expect(
      formatHostTickerText(
        {
          kind: 'countdown',
          targetEpochMs: 10_000,
          completedLabel: 'Done'
        },
        10_500
      )
    ).toBe('Done')

    expect(
      formatHostTickerText(
        {
          kind: 'elapsed',
          startedAtMs: 1_000,
          format: 'hh:mm:ss'
        },
        3_662_000
      )
    ).toBe('01:01:01')

    expect(
      formatHostTickerText(
        {
          kind: 'totp-period',
          periodSec: 30
        },
        10_000
      )
    ).toBe('20s')
  })

  it('renders sanitized MenuBar specs, ticks active countdowns, and tears down tray on clear', () => {
    vi.useFakeTimers()
    let nowMs = 100_000
    const tray = createMockTray()
    const onChange = vi.fn()
    const bridge = new PluginMenuBarBridge({
      now: () => nowMs,
      platform: 'darwin',
      createTray: () => tray,
      onChange
    })

    expect(bridge.setMenuBar('touch-pomodoro-zen', { visible: 'yes' })).toBe(false)
    expect(tray.setTitle).not.toHaveBeenCalled()

    expect(
      bridge.setMenuBar('touch-pomodoro-zen', {
        visible: true,
        title: 'Pomodoro',
        tooltip: 'Focus session active',
        ticker: {
          kind: 'countdown',
          targetEpochMs: nowMs + 65_000,
          format: 'mm:ss'
        }
      })
    ).toBe(true)

    expect(tray.setTitle).toHaveBeenLastCalledWith('Pomodoro 01:05')
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Focus session active')

    nowMs += 5_000
    vi.advanceTimersByTime(1000)
    expect(tray.setTitle).toHaveBeenLastCalledWith('Pomodoro 01:00')

    expect(bridge.clearPlugin('touch-pomodoro-zen')).toBe(true)
    expect(tray.destroy).toHaveBeenCalledTimes(1)
    expect(bridge.listActiveMenuBars()).toEqual([])
    expect(onChange).toHaveBeenLastCalledWith(null, [])

    bridge.dispose()
  })

  it('clears entry when visible is false or null and ignores updates after dispose', () => {
    const tray = createMockTray()
    const bridge = new PluginMenuBarBridge({
      now: () => 50_000,
      createTray: () => tray
    })

    expect(bridge.setMenuBar('demo', { visible: true, title: 'Active' })).toBe(true)
    expect(bridge.getMenuBar('demo')?.renderedTitle).toBe('Active')

    expect(bridge.setMenuBar('demo', { visible: false })).toBe(true)
    expect(bridge.getMenuBar('demo')).toBeNull()
    expect(tray.destroy).toHaveBeenCalledTimes(1)

    bridge.dispose()
    expect(bridge.setMenuBar('demo', { visible: true, title: 'After dispose' })).toBe(false)
  })
})
