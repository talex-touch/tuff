import { describe, expect, it, vi } from 'vitest'
import { assertBenchReportShape } from './agent-bench-shared'
import {
  planSessionTopology,
  projectSessionTree,
  runWireHydrationBenchmark
} from './agent-wire-hydration-benchmark'

// Host boundaries only (same set as the assembler consumer test). The database module singleton
// is replaced by a plain object whose `getDb` the benchmark rebinds to its temporary libSQL file,
// so `conversation-store.getConversation` runs its real query against the seeded corpus.
vi.mock('../src/main/modules/database', () => ({
  databaseModule: {
    getDb: () => {
      throw new Error('database not bound by benchmark')
    }
  }
}))
vi.mock('../src/main/modules/sentry/sentry-service', () => {
  const service = {
    isTelemetryEnabled: vi.fn(() => false),
    isEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn()
  }
  return {
    SentryServiceModule: class {},
    getSentryService: vi.fn(() => service),
    setSentryServiceInstance: vi.fn()
  }
})
vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn(),
  getCurrentScope: vi.fn(() => ({ setTag: vi.fn(), setContext: vi.fn(), setUser: vi.fn() })),
  flush: vi.fn(async () => true)
}))
vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false, windows: false, macOS: false, linux: false }
}))
vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp'),
    isPackaged: false,
    commandLine: {
      appendSwitch: vi.fn(),
      hasSwitch: vi.fn(() => false),
      getSwitchValue: vi.fn(() => '')
    }
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  powerMonitor: { on: vi.fn(), off: vi.fn(), getSystemIdleTime: vi.fn(() => 0) },
  utilityProcess: {}
}))
vi.mock('../src/main/modules/ai/agents', () => ({ agentManager: {}, toolRegistry: {} }))
vi.mock('../src/main/modules/ai/intelligence-sdk', () => ({ tuffIntelligence: {} }))
vi.mock('../src/main/modules/ai/intelligence-mcp-registry', () => ({
  intelligenceMcpRegistry: {}
}))
vi.mock('../src/main/modules/tool-gateway', () => ({ toolGatewayModule: {} }))

describe('agent wire / hydration benchmark', () => {
  it('plans a deterministic two-level parent -> child session topology', () => {
    const sessions = planSessionTopology(12)
    expect(sessions).toHaveLength(12)
    expect(sessions.map((session) => session.role).slice(0, 5)).toEqual([
      'lead',
      'worker',
      'worker',
      'worker',
      'peer'
    ])
    const ids = new Set(sessions.map((session) => session.id))
    for (const session of sessions) {
      if (session.parentSessionId) expect(ids.has(session.parentSessionId)).toBe(true)
    }
    expect(Math.max(...sessions.map((session) => session.depth))).toBe(2)
    expect(JSON.stringify(planSessionTopology(12))).toBe(JSON.stringify(sessions))
  })

  it('projects a sidebar forest, surfacing orphans as roots without looping on cycles', () => {
    const projection = projectSessionTree([
      { sessionId: 'lead', parentSessionId: null },
      { sessionId: 'child', parentSessionId: 'lead' },
      { sessionId: 'grandchild', parentSessionId: 'child' },
      { sessionId: 'orphan', parentSessionId: 'missing' },
      { sessionId: 'self', parentSessionId: 'self' }
    ])
    expect(projection.maxDepth).toBe(2)
    expect(projection.orphans).toBe(2)
    expect(projection.roots.map((root) => root.id).sort()).toEqual(['lead', 'orphan', 'self'])
    expect(projection.nodeCount).toBe(5)
  })

  it('seeds a real migrated libSQL corpus and holds every wire/hydration invariant', async () => {
    const report = await runWireHydrationBenchmark({
      scale: 'custom',
      conversations: 25,
      messages: 200,
      repetitions: 2,
      inboxPageSize: 7,
      historySample: 10
    })
    assertBenchReportShape(report)
    for (const scenario of report.scenarios) {
      for (const [name, passed] of Object.entries(scenario.invariants)) {
        expect(passed, `${scenario.id}.${name}`).toBe(true)
      }
    }
    expect(report.ok).toBe(true)
    expect(report.scenarios.map((scenario) => scenario.id)).toEqual([
      'list-sessions',
      'history-hydration',
      'sidebar-tree',
      'inbox-keyset'
    ])

    const list = report.scenarios[0]!.metrics
    expect(list['page25.queries']).toBe(list['page100.queries'])
    expect(list['page25.queries']!).toBeLessThan(list['naivePerSession.queries']!)
    expect(list['page25.payloadBytes']!).toBeGreaterThan(0)

    const history = report.scenarios[1]!.metrics
    expect(history.messagesLoaded).toBe(10 * 8)
    expect(history.hydratedMessages).toBe(10 * 4)

    const inbox = report.scenarios[3]!.metrics
    expect(inbox.inboxItems).toBe(report.config.inboxItems)
    expect(inbox.pages).toBe(Math.ceil(Number(inbox.inboxItems) / 7))
    expect(inbox.queriesPerPage).toBe(3)

    // Wire payload metrics are byte counts; the report never contains message bodies.
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain('Assistant answer')
    expect(serialized).not.toContain('Proceed with plan A?')
  }, 60_000)
})
