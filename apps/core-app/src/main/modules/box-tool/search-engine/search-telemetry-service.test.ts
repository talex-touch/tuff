import { TuffInputType, type TuffItem, type TuffQuery } from '@talex-touch/utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../db/db-write-scheduler', () => ({
  dbWriteScheduler: {
    getStats: () => ({ queued: 0, processing: false, currentTaskLabel: null })
  }
}))

vi.mock('../../../service/app-task-gate', () => ({
  appTaskGate: {
    getSnapshot: () => ({ activeCount: 0, activeLabels: [] })
  }
}))

vi.mock('../../../utils/perf-monitor', () => ({
  perfMonitor: {
    getRecentEventLoopLagSnapshot: () => null
  }
}))

vi.mock('../../sentry', () => ({
  getSentryService: () => ({
    isTelemetryEnabled: () => false,
    queueNexusTelemetry: vi.fn()
  })
}))

vi.mock('./search-logger', () => ({
  searchLogger: {
    isEnabled: () => false
  }
}))

import {
  SEARCH_TRACE_SCHEMA,
  SearchTelemetryService,
  resolveAppUsageCategory,
  resolveTelemetryCategory,
  type SearchFirstResultMetrics
} from './search-telemetry-service'

describe('search-telemetry-service', () => {
  it('classifies app usage categories by bundleId, title, and sourceId', () => {
    expect(resolveAppUsageCategory('com.microsoft.VSCode', 'Visual Studio Code')).toBe(
      'developer_tools'
    )
    expect(resolveAppUsageCategory('com.google.Chrome', 'Chrome')).toBe('browser')
    expect(resolveAppUsageCategory('com.tinyspeck.slackmacgap', 'Slack')).toBe('communication')
    expect(resolveAppUsageCategory('md.obsidian', 'Obsidian')).toBe('productivity')
    expect(resolveAppUsageCategory('com.spotify.client', 'Spotify')).toBe('media')
    expect(resolveAppUsageCategory('com.figma.Desktop', 'Figma')).toBe('design')
    expect(resolveAppUsageCategory('com.apple.finder', 'Finder')).toBe('system')
    expect(resolveAppUsageCategory('com.unknown.app', 'Unmatched')).toBe('others')
    expect(resolveAppUsageCategory('', '', '')).toBe('others')
  })

  it('resolves L1/L2 telemetry categories for apps, plugins, features, and generic sources', () => {
    const appItem = {
      id: 'app-1',
      kind: 'app',
      source: { id: 'app-provider', type: 'application', name: 'Apps' },
      render: { mode: 'default', basic: { title: 'Warp' } },
      meta: { app: { bundleId: 'dev.warp.Warp-Stable' } }
    } as unknown as TuffItem

    expect(resolveTelemetryCategory(appItem, appItem.meta as Record<string, unknown>)).toEqual({
      level1: 'app',
      level2: 'developer_tools'
    })

    const pluginItem = {
      id: 'plugin-1',
      kind: 'feature',
      source: { id: 'plugin-features', type: 'plugin', name: 'Plugins' },
      render: { mode: 'default', basic: { title: 'JSON' } }
    } as unknown as TuffItem
    expect(resolveTelemetryCategory(pluginItem)).toEqual({
      level1: 'plugin',
      level2: 'others'
    })

    const featureItem = {
      id: 'feat-1',
      kind: 'feature',
      source: { id: 'system', type: 'system', name: 'System' },
      render: { mode: 'default', basic: { title: 'Sleep' } }
    } as unknown as TuffItem
    expect(resolveTelemetryCategory(featureItem)).toEqual({
      level1: 'feature',
      level2: 'others'
    })

    const fileItem = {
      id: 'file-1',
      kind: 'file',
      source: { id: 'file-provider', type: 'file', name: 'Files' },
      render: { mode: 'default', basic: { title: 'notes.md' } }
    } as unknown as TuffItem
    expect(resolveTelemetryCategory(fileItem)).toEqual({
      level1: 'file',
      level2: 'others'
    })
  })

  it('logs structured search traces without plaintext query and includes contention snapshots', () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() }
    const service = new SearchTelemetryService({
      logger,
      isSearchLoggerEnabled: () => true,
      getDbQueueStats: () =>
        ({
          queued: 2,
          processing: true,
          currentTaskLabel: 'files.upsert'
        }) as never,
      getLoopLagSnapshot: () => ({ lagMs: 14, severity: 'warn', at: 12345 }),
      getAppTaskGateSnapshot: () => ({ activeCount: 1, activeLabels: ['scan'] }) as never
    })

    const query: TuffQuery = {
      text: 'super secret prompt',
      inputs: [{ type: TuffInputType.Text, content: 'clip' }]
    }

    service.logSearchTrace({
      event: 'session.end',
      sessionId: 'sess-1',
      query,
      timings: { parseMs: 1.4, providerSelectMs: 2.6, mergeRankMs: 5.2, totalMs: 9.8 },
      result: { firstCount: 2, totalCount: 4 },
      sourceStats: [{ providerId: 'app-provider', status: 'success', duration: 8, resultCount: 2 }],
      includeDetails: true
    })

    expect(logger.info).toHaveBeenCalledTimes(1)
    const logged = String(logger.info.mock.calls[0][0])
    expect(logged).toContain(`[${SEARCH_TRACE_SCHEMA}]`)
    expect(logged).not.toContain('super secret prompt')
    expect(logged).toContain('"queued":2')
    expect(logged).toContain('"lagMs":14')
    expect(logged).toContain('"topSlow"')
  })

  it('releases firstResultMetrics on execute even when telemetry is disabled', () => {
    const firstResultMetrics = new Map<string, SearchFirstResultMetrics>()
    firstResultMetrics.set('sess-privacy', {
      firstResultMs: 40,
      firstResultCount: 3,
      sortingDuration: 5,
      stageDurations: {
        parseDuration: 1,
        providerAggregationDuration: 2,
        mergeRankDuration: 5
      }
    })
    const queueNexusTelemetry = vi.fn()
    const service = new SearchTelemetryService({
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      firstResultMetrics,
      getSentryService: () =>
        ({
          isTelemetryEnabled: () => false,
          queueNexusTelemetry
        }) as never
    })

    const item = {
      id: 'item-1',
      kind: 'app',
      source: { id: 'app-provider', type: 'application', name: 'App Provider' },
      render: { mode: 'default', basic: { title: 'Chrome' } }
    } as unknown as TuffItem

    service.queueExecuteTelemetry('sess-privacy', item, Date.now() - 50)
    expect(firstResultMetrics.has('sess-privacy')).toBe(false)
    expect(queueNexusTelemetry).not.toHaveBeenCalled()
  })

  it('queues feature_use execute telemetry when telemetry is enabled', () => {
    const queueNexusTelemetry = vi.fn()
    const service = new SearchTelemetryService({
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      getSentryService: () =>
        ({
          isTelemetryEnabled: () => true,
          queueNexusTelemetry
        }) as never
    })

    const item = {
      id: 'item-2',
      kind: 'app',
      source: { id: 'app-provider', type: 'application', name: 'App Provider', version: '1.0' },
      render: { mode: 'default', basic: { title: 'Figma' } },
      meta: { app: { bundleId: 'com.figma.Desktop' }, pluginName: 'demo', featureId: 'open' }
    } as unknown as TuffItem

    service.queueExecuteTelemetry('sess-on', item, Date.now() - 120)
    expect(queueNexusTelemetry).toHaveBeenCalledTimes(1)
    expect(queueNexusTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'feature_use',
        metadata: expect.objectContaining({
          sessionId: 'sess-on',
          action: 'execute',
          pluginName: 'demo',
          featureId: 'open',
          usageCategoryL1: 'app',
          usageCategoryL2: 'design'
        })
      })
    )
  })
})
