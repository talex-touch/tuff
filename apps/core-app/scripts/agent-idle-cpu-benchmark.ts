#!/usr/bin/env tsx
/**
 * Zero-token idle CPU / handle / RSS soak benchmark (Layer 2 / Orca `idle-cpu` style).
 *
 * Holds the real long-lived agent-harness components alive with no work flowing and measures
 * what "idle" costs:
 *
 *   - an idle loopback MCP host server (`startMcpHostServer`, 127.0.0.1, ephemeral port), proven
 *     live by one authenticated JSON-RPC `initialize` before the window opens
 *   - an idle libSQL connection on a temporary database file
 *   - N simulated idle session registries, each holding a real `AiStreamFrameCoalescer` (which
 *     must arm no timer while idle) plus a per-session heartbeat watchdog timer
 *   - optionally, a forked Node child process standing in for an idle utility process
 *
 * Reports main / worker / total CPU% (`process.cpuUsage()` delta over wall time), timer wakeups,
 * active libuv resources during the soak, and RSS drift + slope. Everything is torn down in
 * `finally` and the resource census is re-taken afterwards: leaked handles or an orphan child
 * process fail the run.
 *
 * Usage (from apps/core-app):
 *   nice -n 10 pnpm exec tsx scripts/agent-idle-cpu-benchmark.ts --duration-ms 5000 \
 *     --out /tmp/idle.json --markdown-out /tmp/idle.md
 *   nice -n 10 pnpm exec tsx scripts/agent-idle-cpu-benchmark.ts --scale full   # 60 s soak
 */

import type { ChildProcess } from 'node:child_process'
import type { BenchScale, BenchScenarioResult } from './agent-bench-shared'
import { Buffer } from 'node:buffer'
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import {
  activeResourceCounts,
  createReport,
  createTempBenchDb,
  emitReport,
  installMainProcessBoundaryStubs,
  isEntrypoint,
  mib,
  nextTick,
  parseCommonArgs,
  readFlag,
  readNumberFlag,
  round,
  runCli,
  sleep,
  totalResources
} from './agent-bench-shared'

export interface IdleCpuOptions {
  durationMs: number
  baselineMs: number
  sessions: number
  heartbeatMs: number
  worker: boolean
  sampleIntervalMs: number
  cpuBudgetPct: number
}

export const IDLE_SCALE_DEFAULTS: Record<BenchScale, IdleCpuOptions> = {
  quick: {
    durationMs: 5_000,
    baselineMs: 1_000,
    sessions: 32,
    heartbeatMs: 1_000,
    worker: true,
    sampleIntervalMs: 500,
    cpuBudgetPct: 2
  },
  full: {
    durationMs: 60_000,
    baselineMs: 5_000,
    sessions: 128,
    heartbeatMs: 1_000,
    worker: true,
    sampleIntervalMs: 1_000,
    cpuBudgetPct: 2
  }
}

/** CPU% of one core: `(user + system µs) / (wall ms × 1000) × 100`. */
export function cpuPercent(usage: NodeJS.CpuUsage, wallMs: number): number | null {
  if (!(wallMs > 0)) return null
  return round(((usage.user + usage.system) / (wallMs * 1000)) * 100, 3)
}

/** Resource types whose count grew between two censuses (ignores ones that shrank). */
export function leakedResources(
  before: Record<string, number>,
  after: Record<string, number>
): Record<string, number> {
  const leaked: Record<string, number> = {}
  for (const [type, count] of Object.entries(after)) {
    const delta = count - (before[type] ?? 0)
    if (delta > 0) leaked[type] = delta
  }
  return leaked
}

const WORKER_SOURCE = `'use strict'
// Idle utility-process stand-in: answers CPU/RSS reports over IPC and otherwise sleeps.
process.on('message', (message) => {
  if (message === 'report') {
    process.send({ type: 'report', cpu: process.cpuUsage(), rss: process.memoryUsage().rss })
  } else if (message === 'exit') {
    process.disconnect()
  }
})
process.send({ type: 'ready' })
`

interface WorkerHandle {
  child: ChildProcess
  report: () => Promise<{ cpu: NodeJS.CpuUsage; rss: number }>
  stop: () => Promise<boolean>
}

/** Races `promise` against a timer that is always cleared, so no stray Timeout outlives it. */
async function withTimeout<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<F>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function startIdleWorker(dir: string): Promise<WorkerHandle> {
  const file = path.join(dir, 'idle-worker.cjs')
  writeFileSync(file, WORKER_SOURCE, 'utf8')
  const child = fork(file, [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'json'
  })
  let closed = false
  const closedPromise = new Promise<void>((resolve) => {
    child.once('close', () => {
      closed = true
      resolve()
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        child.off('error', onError)
        child.off('exit', onExit)
        child.off('message', onReady)
      }
      const onError = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        cleanup()
        reject(new Error(`idle worker exited before ready (code=${code}, signal=${signal})`))
      }
      const onReady = (): void => {
        cleanup()
        resolve()
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('idle worker did not start'))
      }, 10_000)
      child.once('error', onError)
      child.once('exit', onExit)
      child.once('message', onReady)
    })
  } catch (error) {
    if (!closed) {
      child.kill('SIGKILL')
      await withTimeout(closedPromise, 2_000, undefined)
    }
    throw error
  }
  return {
    child,
    report: () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('idle worker report timeout')), 5_000)
        child.once('message', (message: { cpu: NodeJS.CpuUsage; rss: number }) => {
          clearTimeout(timer)
          resolve(message)
        })
        child.send('report')
      }),
    stop: async () => {
      if (closed) return true
      if (child.connected) child.send('exit')
      const exited = await withTimeout(
        closedPromise.then(() => true),
        3_000,
        false
      )
      if (!exited) {
        child.kill('SIGKILL')
        await withTimeout(closedPromise, 2_000, undefined)
      }
      return closed
    }
  }
}

function postJson(
  url: string,
  token: string,
  body: unknown
): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: 'POST',
        agent: false,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          connection: 'close'
        }
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8')
          })
        )
      }
    )
    request.on('error', reject)
    request.end(payload)
  })
}

async function isPortClosed(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = new net.Socket()
    socket.once('connect', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(true)
    })
    socket.connect(port, '127.0.0.1')
  })
}

export async function runIdleCpuBenchmark(
  input: Partial<IdleCpuOptions> & { scale?: BenchScale | 'custom' }
) {
  installMainProcessBoundaryStubs()
  const options: IdleCpuOptions = {
    ...IDLE_SCALE_DEFAULTS.quick,
    ...Object.fromEntries(
      Object.entries(input).filter(([key, value]) => key !== 'scale' && value !== undefined)
    )
  }
  const [{ startMcpHostServer }, { AiStreamFrameCoalescer }] = await Promise.all([
    import('../src/main/modules/mcp-host/mcp-host-server'),
    import('../src/main/modules/ai/ai-stream-coalescer')
  ])

  const scenarios: BenchScenarioResult[] = []
  // Let module-load I/O settle before the first census.
  await sleep(50)
  await nextTick()
  const resourcesBefore = activeResourceCounts()

  // ------------------------------------------------------------------ baseline (bare process)
  if (options.baselineMs > 0) {
    const cpuStart = process.cpuUsage()
    const wallStart = performance.now()
    await sleep(options.baselineMs)
    const wallMs = performance.now() - wallStart
    scenarios.push({
      id: 'baseline',
      label: 'Bare Node process (no components)',
      metrics: {
        wallMs: round(wallMs),
        'cpuPct.main': cpuPercent(process.cpuUsage(cpuStart), wallMs),
        rssMiB: mib(process.memoryUsage().rss)
      },
      invariants: {}
    })
  }

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'tuff-idle-cpu-'))
  const token = randomBytes(24).toString('hex')
  let server: Awaited<ReturnType<typeof startMcpHostServer>> | null = null
  let bench: Awaited<ReturnType<typeof createTempBenchDb>> | null = null
  let worker: WorkerHandle | null = null
  const heartbeatTimers: NodeJS.Timeout[] = []
  const coalescers: Array<InstanceType<typeof AiStreamFrameCoalescer>> = []
  let samplerTimer: NodeJS.Timeout | undefined
  let mcpAnswered = false
  let workerExited = !options.worker
  let serverPort = 0
  let heartbeats = 0
  const rssSamples: number[] = []
  let idleScenario: BenchScenarioResult | null = null

  try {
    server = await startMcpHostServer({
      port: 0,
      token,
      serverVersion: '0.0.0-bench',
      listTools: () => [],
      callTool: async () => {
        throw new Error('idle benchmark never calls tools')
      }
    })
    serverPort = server.port
    const initialize = await postJson(server.url, token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'bench', version: '0' }
      }
    })
    mcpAnswered = initialize.status === 200 && initialize.body.includes('"result"')

    bench = await createTempBenchDb('idle-cpu-db', { migrate: false })
    await bench.client.execute(
      'CREATE TABLE IF NOT EXISTS idle_probe (id INTEGER PRIMARY KEY, v TEXT)'
    )
    await bench.client.execute('SELECT count(*) FROM idle_probe')

    const lastSeen = new Float64Array(options.sessions)
    for (let index = 0; index < options.sessions; index += 1) {
      coalescers.push(new AiStreamFrameCoalescer(() => undefined))
      const timer = setInterval(() => {
        heartbeats += 1
        lastSeen[index] = Date.now()
      }, options.heartbeatMs)
      timer.unref()
      heartbeatTimers.push(timer)
    }

    if (options.worker) worker = await startIdleWorker(tempDir)

    // Settle startup work before opening the soak window.
    await sleep(Math.min(250, Math.max(50, options.heartbeatMs / 4)))
    const resourcesDuring = activeResourceCounts()
    const workerStart = worker ? await worker.report() : null
    heartbeats = 0
    const rssStart = process.memoryUsage().rss
    rssSamples.push(rssStart)
    samplerTimer = setInterval(() => {
      rssSamples.push(process.memoryUsage().rss)
    }, options.sampleIntervalMs)
    const cpuStart = process.cpuUsage()
    const wallStart = performance.now()
    await sleep(options.durationMs)
    const cpu = process.cpuUsage(cpuStart)
    const wallMs = performance.now() - wallStart
    clearInterval(samplerTimer)
    samplerTimer = undefined
    const rssEnd = process.memoryUsage().rss
    rssSamples.push(rssEnd)
    const workerEnd = worker ? await worker.report() : null

    const mainPct = cpuPercent(cpu, wallMs)
    const workerPct =
      workerStart && workerEnd
        ? cpuPercent(
            {
              user: workerEnd.cpu.user - workerStart.cpu.user,
              system: workerEnd.cpu.system - workerStart.cpu.system
            },
            wallMs
          )
        : null
    const totalPct = mainPct === null ? null : round(mainPct + (workerPct ?? 0), 3)
    const driftBytes = rssEnd - rssStart
    const expectedBeats = Math.floor(wallMs / options.heartbeatMs) * options.sessions
    idleScenario = {
      id: 'idle-held',
      label: `MCP host + libSQL + ${options.sessions} idle sessions${options.worker ? ' + forked worker' : ''}`,
      metrics: {
        wallMs: round(wallMs),
        sessions: options.sessions,
        'cpuPct.main': mainPct,
        'cpuPct.worker': workerPct,
        'cpuPct.total': totalPct,
        cpuMsPerMin: round(((cpu.user + cpu.system) / 1000 / wallMs) * 60_000, 1),
        heartbeats,
        wakeupsPerSec: round((heartbeats / wallMs) * 1000, 2),
        'activeResources.during': totalResources(resourcesDuring),
        'activeResources.tcpServers': resourcesDuring.TCPServerWrap ?? 0,
        'rss.startMiB': mib(rssStart),
        'rss.endMiB': mib(rssEnd),
        'rss.maxMiB': mib(Math.max(...rssSamples)),
        rssDriftMiB: mib(driftBytes),
        rssSlopeMiBPerMin: round(mib(driftBytes) / (wallMs / 60_000), 3),
        'worker.rssMiB': workerEnd ? mib(workerEnd.rss) : null,
        overCpuBudget: totalPct === null ? null : totalPct > options.cpuBudgetPct ? 1 : 0
      },
      invariants: {
        mcpServerAnswered: mcpAnswered,
        heartbeatsFired:
          options.durationMs < options.heartbeatMs || heartbeats >= Math.floor(expectedBeats * 0.5),
        // The coalescer's flush timer is unref'd (invisible to the resource census), so read its
        // slot directly: an idle coalescer must hold no pending timer at all.
        coalescersArmNoIdleTimers: coalescers.every(
          (coalescer) => (coalescer as unknown as { timer?: unknown }).timer === undefined
        )
      }
    }
  } finally {
    if (samplerTimer) clearInterval(samplerTimer)
    for (const timer of heartbeatTimers) clearInterval(timer)
    for (const coalescer of coalescers) coalescer.dispose()
    if (worker) workerExited = await worker.stop().catch(() => false)
    if (server) await server.close().catch(() => undefined)
    if (bench) bench.close()
    rmSync(tempDir, { recursive: true, force: true })
  }

  // Post-cleanup census: everything opened above must be gone.
  await sleep(50)
  await nextTick()
  const resourcesAfter = activeResourceCounts()
  const leaked = leakedResources(resourcesBefore, resourcesAfter)
  let leakNote: string | null = null
  const serverClosed = serverPort > 0 ? await isPortClosed(serverPort) : true
  if (idleScenario) {
    idleScenario.metrics['activeResources.before'] = totalResources(resourcesBefore)
    idleScenario.metrics['activeResources.after'] = totalResources(resourcesAfter)
    idleScenario.metrics.leakedHandles = Object.values(leaked).reduce(
      (sum, value) => sum + value,
      0
    )
    if (Object.keys(leaked).length > 0)
      leakNote = `Leaked resource types: ${JSON.stringify(leaked)}`
    idleScenario.invariants.noLeakedHandles = Object.keys(leaked).length === 0
    idleScenario.invariants.mcpPortClosedAfterCleanup = serverClosed
    idleScenario.invariants.workerExitedCleanly = workerExited
    scenarios.push(idleScenario)
  }

  return createReport(
    'agent-idle-cpu',
    input.scale ?? 'custom',
    {
      durationMs: options.durationMs,
      baselineMs: options.baselineMs,
      sessions: options.sessions,
      heartbeatMs: options.heartbeatMs,
      worker: options.worker,
      cpuBudgetPct: options.cpuBudgetPct
    },
    scenarios,
    [
      'CPU% is one-core percent from process.cpuUsage() over wall time; worker CPU comes from the child over IPC.',
      `overCpuBudget compares cpuPct.total with the ${options.cpuBudgetPct}% idle budget and is informational (machine-dependent), not an invariant.`,
      ...(leakNote ? [leakNote] : [])
    ]
  )
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const args = parseCommonArgs(argv)
  const defaults = IDLE_SCALE_DEFAULTS[args.scale]
  const durationMs = readNumberFlag(argv, '--duration-ms', defaults.durationMs, { min: 100 })
  const sessions = readNumberFlag(argv, '--sessions', defaults.sessions, { min: 0, max: 10_000 })
  const report = await runIdleCpuBenchmark({
    scale:
      durationMs === defaults.durationMs && sessions === defaults.sessions ? args.scale : 'custom',
    durationMs,
    baselineMs: readNumberFlag(argv, '--baseline-ms', defaults.baselineMs, { min: 0 }),
    sessions,
    heartbeatMs: readNumberFlag(argv, '--heartbeat-ms', defaults.heartbeatMs, { min: 10 }),
    worker: !argv.includes('--no-worker'),
    sampleIntervalMs: readNumberFlag(argv, '--sample-interval-ms', defaults.sampleIntervalMs, {
      min: 50
    }),
    cpuBudgetPct:
      Number(readFlag(argv, '--cpu-budget-pct') ?? defaults.cpuBudgetPct) || defaults.cpuBudgetPct
  })
  return emitReport(report, args).exitCode
}

if (isEntrypoint(import.meta.url)) {
  runCli(main)
}
