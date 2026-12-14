import type { ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false, commandLine: { appendSwitch: vi.fn() } },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn()
}))

vi.mock('../../../core/touch-window', () => ({ TouchWindow: class {} }))
vi.mock('../widget/widget-manager', () => ({ widgetManager: {} }))
vi.mock('../../box-tool/addon/apps/app-provider', () => ({ appProvider: {} }))

import { PluginIssueSnapshotService } from './plugin-issue-snapshot-service'

function createPlugin(
  name: string,
  issues: ITouchPlugin['issues'],
  internal = false
): ITouchPlugin {
  return {
    name,
    issues,
    meta: internal ? { internal: true } : undefined
  } as unknown as ITouchPlugin
}

afterEach(() => {
  vi.useRealTimers()
})

describe('PluginIssueSnapshotService', () => {
  it('broadcasts issue-created, issue-updated, and issue-deleted deltas accurately', () => {
    const broadcast = vi.fn()
    const service = new PluginIssueSnapshotService({
      broadcast
    } as unknown as ITuffTransportMain)

    const plugin = createPlugin('demo', [
      { id: 'i1', type: 'warning', message: 'first', source: 'manifest', timestamp: 1 }
    ])
    service.remember(plugin)
    expect(broadcast).not.toHaveBeenCalled()

    // No change -> returns false
    expect(service.emitDelta(plugin)).toBe(false)

    // Update i1 and add i2
    plugin.issues = [
      { id: 'i1', type: 'error', message: 'updated', source: 'manifest', timestamp: 2 },
      { id: 'i2', type: 'warning', message: 'second', source: 'runtime', timestamp: 3 }
    ]
    expect(service.emitDelta(plugin)).toBe(true)
    expect(broadcast).toHaveBeenCalledWith(
      PluginEvents.push.stateChanged,
      expect.objectContaining({ type: 'issue-updated', name: 'demo' })
    )
    expect(broadcast).toHaveBeenCalledWith(
      PluginEvents.push.stateChanged,
      expect.objectContaining({ type: 'issue-created', name: 'demo' })
    )

    // Remove i2
    broadcast.mockClear()
    plugin.issues = [plugin.issues[0]]
    expect(service.emitDelta(plugin)).toBe(true)
    expect(broadcast).toHaveBeenCalledWith(PluginEvents.push.stateChanged, {
      type: 'issue-deleted',
      name: 'demo',
      issueId: 'i2'
    })
  })

  it('periodically emits issues-reset for non-internal plugins when idle', () => {
    vi.useFakeTimers()
    const broadcast = vi.fn()
    const service = new PluginIssueSnapshotService({
      broadcast
    } as unknown as ITuffTransportMain)

    const externalPlugin = createPlugin('ext', [
      { id: 'a', type: 'warning', message: 'warn', source: 'manifest', timestamp: 1 }
    ])
    const internalPlugin = createPlugin('int', [], true)
    let busy = true

    service.startPeriodicResync({
      isBusy: () => busy,
      getPlugins: () => [externalPlugin, internalPlugin],
      intervalMs: 1_000
    })

    // Skipped while busy
    vi.advanceTimersByTime(1_000)
    expect(broadcast).not.toHaveBeenCalled()

    // Emits reset only for non-internal plugin when idle
    busy = false
    vi.advanceTimersByTime(1_000)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenCalledWith(
      PluginEvents.push.stateChanged,
      expect.objectContaining({ type: 'issues-reset', name: 'ext' })
    )

    service.stopPeriodicResync()
    broadcast.mockClear()
    vi.advanceTimersByTime(5_000)
    expect(broadcast).not.toHaveBeenCalled()
  })
})
