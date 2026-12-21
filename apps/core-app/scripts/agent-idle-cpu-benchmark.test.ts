import { describe, expect, it, vi } from 'vitest'
import { assertBenchReportShape } from './agent-bench-shared'
import { cpuPercent, leakedResources, runIdleCpuBenchmark } from './agent-idle-cpu-benchmark'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false }
}))

describe('agent idle CPU benchmark', () => {
  it('computes one-core CPU percent and resource growth', () => {
    expect(cpuPercent({ user: 5_000, system: 5_000 }, 1_000)).toBe(1)
    expect(cpuPercent({ user: 0, system: 0 }, 0)).toBeNull()
    expect(
      leakedResources({ Timeout: 2, PipeWrap: 1 }, { Timeout: 2, PipeWrap: 0, TCPServerWrap: 1 })
    ).toEqual({
      TCPServerWrap: 1
    })
  })

  it('holds the real MCP host, libSQL, idle sessions and a forked worker, then tears everything down', async () => {
    const report = await runIdleCpuBenchmark({
      scale: 'custom',
      durationMs: 400,
      baselineMs: 100,
      sessions: 6,
      heartbeatMs: 50,
      worker: true,
      sampleIntervalMs: 100
    })
    assertBenchReportShape(report)
    expect(report.scenarios.map((scenario) => scenario.id)).toEqual(['baseline', 'idle-held'])
    const idle = report.scenarios[1]!
    expect(idle.invariants.mcpServerAnswered).toBe(true)
    expect(idle.invariants.heartbeatsFired).toBe(true)
    expect(idle.invariants.coalescersArmNoIdleTimers).toBe(true)
    expect(idle.invariants.mcpPortClosedAfterCleanup).toBe(true)
    expect(idle.invariants.workerExitedCleanly).toBe(true)
    // Nothing this benchmark opened (server, sockets, child process) may survive cleanup. The
    // census of the Vitest worker's own IPC/timers is outside the benchmark's control, so only
    // the component resource types are asserted here; the CLI asserts the full census.
    expect(report.notes.join('\n')).not.toMatch(/TCPServerWrap|TCPSocketWrap|ProcessWrap/)
    for (const key of [
      'cpuPct.main',
      'cpuPct.worker',
      'cpuPct.total',
      'rss.startMiB',
      'rss.endMiB'
    ]) {
      expect(typeof idle.metrics[key], key).toBe('number')
    }
    expect(idle.metrics['activeResources.tcpServers']).toBe(1)
    expect(Number(idle.metrics.heartbeats)).toBeGreaterThan(0)
  }, 30_000)
})
