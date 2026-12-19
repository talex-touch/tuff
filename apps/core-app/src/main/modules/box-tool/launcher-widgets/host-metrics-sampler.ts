import type { CpuInfo } from 'node:os'
import type { QuickOpsLocalIpInfo } from '@talex-touch/utils/transport/events/types'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import process from 'node:process'
import { createLogger } from '../../../utils/logger'
import { getLocalIpAddresses } from '../../quick-ops/quick-ops-network-service'

const metricsLog = createLogger('LauncherWidgets').child('HostMetrics')

export const HOST_METRICS_HISTORY_LIMIT = 61
export const HOST_METRICS_DEFAULT_INTERVAL_MS = 1_000
const COMMAND_TIMEOUT_MS = 900
const COMMAND_MAX_BUFFER = 512 * 1024

export interface HostCpuSample {
  readonly status: 'ready' | 'degraded'
  readonly usagePercent: number
  readonly peakPercent: number
  readonly cores: number
  readonly loadAverage: readonly [number, number, number]
  readonly history: readonly number[]
  readonly reasonCode?: string
  readonly reasonMessageKey?: string
}

export interface HostMemorySample {
  readonly status: 'ready' | 'degraded'
  readonly totalBytes: number
  readonly usedBytes: number
  readonly freeBytes: number
  readonly usedPercent: number
  readonly source: 'vm_stat' | 'proc-meminfo' | 'os-freemem'
  readonly history: readonly number[]
  readonly reasonCode?: string
  readonly reasonMessageKey?: string
}

export interface HostNetworkSample {
  readonly status: 'ready' | 'degraded'
  readonly rxBytesPerSec: number
  readonly txBytesPerSec: number
  readonly rxHistory: readonly number[]
  readonly txHistory: readonly number[]
  readonly primaryInterface: string | null
  readonly localIp: string | null
  readonly reasonCode?: string
  readonly reasonMessageKey?: string
}

export interface HostMetricsSnapshot {
  readonly sampledAt: number
  readonly cpu: HostCpuSample
  readonly memory: HostMemorySample
  readonly network: HostNetworkSample
}

export type HostMetricsListener = (snapshot: HostMetricsSnapshot) => void

export type HostMetricsExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; windowsHide?: boolean }
) => Promise<{ stdout: string; stderr: string }>

export interface HostMetricsSamplerDeps {
  platform?: NodeJS.Platform
  intervalMs?: number
  historyLimit?: number
  now?: () => number
  readCpus?: () => CpuInfo[]
  readTotalMem?: () => number
  readFreeMem?: () => number
  readLoadAvg?: () => number[]
  readLocalIps?: () => QuickOpsLocalIpInfo[]
  execFileFn?: HostMetricsExecFileFn
  readFileFn?: (filePath: string) => Promise<string>
}

interface CpuTotals {
  idle: number
  total: number
}

interface NetCounterSnapshot {
  timestampMs: number
  rxBytes: number
  txBytes: number
}

export interface ParsedNetworkCounters {
  rxBytes: number
  txBytes: number
  interfaceName?: string
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; windowsHide?: boolean }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        windowsHide: options.windowsHide ?? true,
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error)
          return
        }
        resolve({
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
        })
      }
    )
  })
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Number(value.toFixed(1))))
}

function summarizeCpuTimes(cpus: readonly CpuInfo[]): CpuTotals {
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    const times = cpu.times
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { idle, total }
}

function normalizeLoadAvg(values: readonly number[]): [number, number, number] {
  const safe = (index: number): number => {
    const raw = values[index]
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Number(raw.toFixed(2)) : 0
  }
  return [safe(0), safe(1), safe(2)]
}

/**
 * Parses macOS `vm_stat` output to compute pressure-aware active memory usage
 * matching Activity Monitor's "Memory Used" accounting rather than raw `os.freemem()`.
 */
export function parseDarwinVmStatUsedBytes(stdout: string, totalBytes: number): number | null {
  if (!stdout.trim() || !Number.isFinite(totalBytes) || totalBytes <= 0) return null

  const pageSizeMatch = /page size of (\d+) bytes/i.exec(stdout)
  const pageSize = pageSizeMatch?.[1] ? Number(pageSizeMatch[1]) : 4096
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null

  const pages = new Map<string, number>()
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*"?([^":]+)"?\s*:\s*(\d+)\.?\s*$/.exec(line)
    if (!match?.[1] || !match[2]) continue
    const value = Number(match[2])
    if (Number.isFinite(value) && value >= 0) {
      pages.set(match[1].trim().toLowerCase(), value)
    }
  }

  const wired = pages.get('pages wired down')
  const compressed = pages.get('pages occupied by compressor') ?? 0
  const anonymous = pages.get('anonymous pages')
  const purgeable = pages.get('pages purgeable') ?? 0
  const active = pages.get('pages active')

  if (wired === undefined && active === undefined && anonymous === undefined) {
    return null
  }

  let usedPages: number
  if (anonymous !== undefined) {
    // Activity Monitor Memory Used = App Memory (Anonymous - Purgeable) + Wired + Compressed
    usedPages = Math.max(0, anonymous - purgeable) + (wired ?? 0) + compressed
  } else {
    usedPages = (active ?? 0) + (wired ?? 0) + compressed
  }

  const usedBytes = Math.round(usedPages * pageSize)
  return Math.max(0, Math.min(totalBytes, usedBytes))
}

/**
 * Parses Linux `/proc/meminfo` (`MemTotal` - `MemAvailable`) so reclaimable page cache
 * is not misreported as memory pressure.
 */
export function parseLinuxProcMeminfoUsedBytes(
  content: string,
  fallbackTotalBytes: number
): { totalBytes: number; usedBytes: number; freeBytes: number } | null {
  if (!content.trim()) return null

  const readKb = (field: string): number | null => {
    const pattern = new RegExp(`^${field}:\\s+(\\d+)\\s+kB`, 'm')
    const match = pattern.exec(content)
    if (!match?.[1]) return null
    const parsed = Number(match[1])
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }

  const totalKb = readKb('MemTotal')
  const availableKb = readKb('MemAvailable')
  if (totalKb === null || availableKb === null || totalKb <= 0) return null

  const totalBytes = totalKb * 1024
  const freeBytes = Math.min(totalBytes, availableKb * 1024)
  const usedBytes = Math.max(0, totalBytes - freeBytes)
  return {
    totalBytes: totalBytes > 0 ? totalBytes : fallbackTotalBytes,
    usedBytes,
    freeBytes
  }
}

/**
 * Parses macOS `netstat -ibn` link-layer (`<Link#...>`) interface byte counters.
 * Counts from the right end of each row so lines with or without a MAC address parse identically.
 */
export function parseDarwinNetstatCounters(
  stdout: string,
  preferredInterface?: string | null
): ParsedNetworkCounters | null {
  const byInterface = new Map<string, { rxBytes: number; txBytes: number }>()

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('Name')) continue
    const parts = line.split(/\s+/)
    if (parts.length < 10) continue

    const name = parts[0]!.replace(/\*$/, '')
    const network = parts[2]
    if (!network || !network.startsWith('<Link#')) continue
    if (!name || name.startsWith('lo')) continue

    const rxBytes = Number(parts[parts.length - 5])
    const txBytes = Number(parts[parts.length - 2])
    if (!Number.isFinite(rxBytes) || !Number.isFinite(txBytes) || rxBytes < 0 || txBytes < 0) {
      continue
    }

    if (!byInterface.has(name)) {
      byInterface.set(name, { rxBytes, txBytes })
    }
  }

  if (byInterface.size === 0) return null

  if (preferredInterface && byInterface.has(preferredInterface)) {
    const target = byInterface.get(preferredInterface)!
    return {
      rxBytes: target.rxBytes,
      txBytes: target.txBytes,
      interfaceName: preferredInterface
    }
  }

  let rxBytes = 0
  let txBytes = 0
  for (const entry of byInterface.values()) {
    rxBytes += entry.rxBytes
    txBytes += entry.txBytes
  }
  return {
    rxBytes,
    txBytes,
    interfaceName: preferredInterface ?? Array.from(byInterface.keys())[0]
  }
}

/**
 * Parses Linux `/proc/net/dev` byte counters (skipping loopback `lo`).
 */
export function parseLinuxProcNetDevCounters(
  content: string,
  preferredInterface?: string | null
): ParsedNetworkCounters | null {
  const byInterface = new Map<string, { rxBytes: number; txBytes: number }>()

  for (const rawLine of content.split(/\r?\n/)) {
    const colonIndex = rawLine.indexOf(':')
    if (colonIndex < 0) continue
    const name = rawLine.slice(0, colonIndex).trim()
    if (!name || name === 'lo') continue

    const fields = rawLine
      .slice(colonIndex + 1)
      .trim()
      .split(/\s+/)
    if (fields.length < 16) continue

    const rxBytes = Number(fields[0])
    const txBytes = Number(fields[8])
    if (!Number.isFinite(rxBytes) || !Number.isFinite(txBytes) || rxBytes < 0 || txBytes < 0) {
      continue
    }

    byInterface.set(name, { rxBytes, txBytes })
  }

  if (byInterface.size === 0) return null

  if (preferredInterface && byInterface.has(preferredInterface)) {
    const target = byInterface.get(preferredInterface)!
    return {
      rxBytes: target.rxBytes,
      txBytes: target.txBytes,
      interfaceName: preferredInterface
    }
  }

  let rxBytes = 0
  let txBytes = 0
  for (const entry of byInterface.values()) {
    rxBytes += entry.rxBytes
    txBytes += entry.txBytes
  }
  return {
    rxBytes,
    txBytes,
    interfaceName: preferredInterface ?? Array.from(byInterface.keys())[0]
  }
}

/**
 * Parses Windows `netstat -e` byte counters (locale-agnostic: first line containing two integers
 * is always the Bytes Sent/Received row).
 */
export function parseWindowsNetstatECounters(stdout: string): ParsedNetworkCounters | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    const match = /(\d+)\s+(\d+)\s*$/.exec(trimmed)
    if (!match?.[1] || !match[2]) continue
    const rxBytes = Number(match[1])
    const txBytes = Number(match[2])
    if (Number.isFinite(rxBytes) && Number.isFinite(txBytes) && rxBytes >= 0 && txBytes >= 0) {
      return { rxBytes, txBytes }
    }
  }
  return null
}

function pushRing(buffer: number[], value: number, limit: number): void {
  buffer.push(value)
  if (buffer.length > limit) {
    buffer.splice(0, buffer.length - limit)
  }
}

/**
 * Ref-counted 1 Hz shared hardware sampler for Launcher Widgets (`cpu-usage`, `memory-usage`,
 * `network-speed`).
 *
 * Resource & isolation invariants:
 * - Zero timers allocated before first `acquire()` and guaranteed 0 active timers once `refCount === 0`.
 * - Single shared interval across all active hardware widgets (never one timer per widget).
 * - Fixed 61-sample ring buffers (~60 seconds at 1 Hz) to bound RSS.
 * - Per-metric failure isolation: a failure in memory or network counters degrades only that metric.
 */
export class HostMetricsSampler {
  private readonly platform: NodeJS.Platform
  private readonly intervalMs: number
  private readonly historyLimit: number
  private readonly now: () => number
  private readonly readCpus: () => CpuInfo[]
  private readonly readTotalMem: () => number
  private readonly readFreeMem: () => number
  private readonly readLoadAvg: () => number[]
  private readonly readLocalIps: () => QuickOpsLocalIpInfo[]
  private readonly execFileFn: HostMetricsExecFileFn
  private readonly readFileFn: (filePath: string) => Promise<string>

  private readonly listeners = new Set<HostMetricsListener>()
  private readonly cpuHistory: number[] = []
  private readonly memoryHistory: number[] = []
  private readonly rxHistory: number[] = []
  private readonly txHistory: number[] = []

  private refCount = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private inFlight: Promise<HostMetricsSnapshot> | null = null
  private lastSnapshot: HostMetricsSnapshot | null = null
  private prevCpuTotals: CpuTotals | null = null
  private prevNetCounters: NetCounterSnapshot | null = null
  private disposed = false

  constructor(deps: HostMetricsSamplerDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.intervalMs = Math.max(100, deps.intervalMs ?? HOST_METRICS_DEFAULT_INTERVAL_MS)
    this.historyLimit = Math.max(2, deps.historyLimit ?? HOST_METRICS_HISTORY_LIMIT)
    this.now = deps.now ?? Date.now
    this.readCpus = deps.readCpus ?? (() => os.cpus())
    this.readTotalMem = deps.readTotalMem ?? (() => os.totalmem())
    this.readFreeMem = deps.readFreeMem ?? (() => os.freemem())
    this.readLoadAvg = deps.readLoadAvg ?? (() => os.loadavg())
    this.readLocalIps = deps.readLocalIps ?? getLocalIpAddresses
    this.execFileFn = deps.execFileFn ?? defaultExecFile
    this.readFileFn = deps.readFileFn ?? ((filePath) => readFile(filePath, 'utf8'))
  }

  getRefCount(): number {
    return this.refCount
  }

  getActiveTimerCount(): number {
    return this.timer ? 1 : 0
  }

  getLastSnapshot(): HostMetricsSnapshot | null {
    return this.lastSnapshot
  }

  /**
   * Acquires a shared sampling lease. Transitions `refCount` 0 -> 1 start the shared 1s loop and
   * trigger an immediate sample; returning the idempotent release callback drops `refCount` and
   * stops the timer as soon as it reaches 0.
   */
  acquire(listener?: HostMetricsListener): () => void {
    if (this.disposed) {
      return () => undefined
    }

    if (listener) {
      this.listeners.add(listener)
    }

    this.refCount += 1
    if (this.refCount === 1) {
      this.startLoop()
    }

    let released = false
    return () => {
      if (released) return
      released = true
      if (listener) {
        this.listeners.delete(listener)
      }
      if (this.refCount > 0) {
        this.refCount -= 1
      }
      if (this.refCount === 0) {
        this.stopLoop()
      }
    }
  }

  /**
   * Takes one bounded sample immediately (deduplicating concurrent callers).
   */
  async sampleOnce(): Promise<HostMetricsSnapshot> {
    if (this.inFlight) {
      return await this.inFlight
    }

    const run = this.collectSnapshot()
    this.inFlight = run
    try {
      const snapshot = await run
      if (!this.disposed) {
        this.lastSnapshot = snapshot
        if (this.refCount > 0) {
          this.emitSnapshot(snapshot)
        }
      }
      return snapshot
    } finally {
      if (this.inFlight === run) {
        this.inFlight = null
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.refCount = 0
    this.listeners.clear()
    this.stopLoop()
  }

  private startLoop(): void {
    if (this.timer || this.disposed) return
    void this.sampleOnce().catch((error) => {
      metricsLog.debug('Initial host metrics sample failed', { error })
    })
    this.timer = setInterval(() => {
      if (this.disposed || this.refCount <= 0) {
        this.stopLoop()
        return
      }
      void this.sampleOnce().catch((error) => {
        metricsLog.debug('Periodic host metrics sample failed', { error })
      })
    }, this.intervalMs)
    this.timer.unref?.()
  }

  private stopLoop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    // Reset delta baselines on suspend so resuming after an arbitrary hidden pause does not
    // compute an average across minutes of hidden time or spike throughput.
    this.prevCpuTotals = null
    this.prevNetCounters = null
  }

  private emitSnapshot(snapshot: HostMetricsSnapshot): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        metricsLog.warn('HostMetricsSampler listener threw', { error })
      }
    }
  }

  private async collectSnapshot(): Promise<HostMetricsSnapshot> {
    const sampledAt = this.now()
    const cpu = this.sampleCpu()
    const [memory, network] = await Promise.all([
      this.sampleMemory(),
      this.sampleNetwork(sampledAt)
    ])

    return {
      sampledAt,
      cpu,
      memory,
      network
    }
  }

  private sampleCpu(): HostCpuSample {
    try {
      const cpuList = this.readCpus()
      const loadAverage = normalizeLoadAvg(this.readLoadAvg())
      if (!Array.isArray(cpuList) || cpuList.length === 0) {
        return {
          status: 'degraded',
          usagePercent: 0,
          peakPercent: this.getPeak(this.cpuHistory),
          cores: 0,
          loadAverage,
          history: [...this.cpuHistory],
          reasonCode: 'CPU_METRICS_UNAVAILABLE',
          reasonMessageKey: 'corebox.widgets.degraded.cpuUnavailable'
        }
      }

      const current = summarizeCpuTimes(cpuList)
      let usagePercent = 0
      if (this.prevCpuTotals) {
        const totalDelta = current.total - this.prevCpuTotals.total
        const idleDelta = current.idle - this.prevCpuTotals.idle
        if (totalDelta > 0) {
          usagePercent = clampPercent(((totalDelta - idleDelta) / totalDelta) * 100)
        }
      } else if (current.total > 0) {
        // First sample after acquire: use instantaneous busy share from loadavg bounded by core count
        // when available, else overall non-idle ratio, then lock onto exact tick delta on tick 2.
        const loadRatio =
          loadAverage[0] > 0 && cpuList.length > 0 ? (loadAverage[0] / cpuList.length) * 100 : null
        usagePercent =
          loadRatio !== null
            ? clampPercent(loadRatio)
            : clampPercent(((current.total - current.idle) / current.total) * 100)
      }
      this.prevCpuTotals = current

      pushRing(this.cpuHistory, usagePercent, this.historyLimit)
      return {
        status: 'ready',
        usagePercent,
        peakPercent: this.getPeak(this.cpuHistory),
        cores: cpuList.length,
        loadAverage,
        history: [...this.cpuHistory]
      }
    } catch (error) {
      metricsLog.debug('CPU metrics sampling degraded', { error })
      return {
        status: 'degraded',
        usagePercent: 0,
        peakPercent: this.getPeak(this.cpuHistory),
        cores: 0,
        loadAverage: [0, 0, 0],
        history: [...this.cpuHistory],
        reasonCode: 'CPU_METRICS_FAILED',
        reasonMessageKey: 'corebox.widgets.degraded.cpuUnavailable'
      }
    }
  }

  private async sampleMemory(): Promise<HostMemorySample> {
    try {
      const totalBytes = this.readTotalMem()
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
        return {
          status: 'degraded',
          totalBytes: 0,
          usedBytes: 0,
          freeBytes: 0,
          usedPercent: 0,
          source: 'os-freemem',
          history: [...this.memoryHistory],
          reasonCode: 'MEMORY_METRICS_UNAVAILABLE',
          reasonMessageKey: 'corebox.widgets.degraded.memoryUnavailable'
        }
      }

      let usedBytes: number | null = null
      let freeBytes: number | null = null
      let source: HostMemorySample['source'] = 'os-freemem'

      if (this.platform === 'darwin') {
        try {
          const { stdout } = await this.execFileFn('vm_stat', [], {
            timeout: COMMAND_TIMEOUT_MS,
            maxBuffer: COMMAND_MAX_BUFFER
          })
          const parsed = parseDarwinVmStatUsedBytes(stdout, totalBytes)
          if (parsed !== null) {
            usedBytes = parsed
            freeBytes = Math.max(0, totalBytes - parsed)
            source = 'vm_stat'
          }
        } catch {
          // Fall back cleanly to os.freemem().
        }
      } else if (this.platform === 'linux') {
        try {
          const content = await this.readFileFn('/proc/meminfo')
          const parsed = parseLinuxProcMeminfoUsedBytes(content, totalBytes)
          if (parsed) {
            usedBytes = parsed.usedBytes
            freeBytes = parsed.freeBytes
            source = 'proc-meminfo'
          }
        } catch {
          // Fall back cleanly to os.freemem().
        }
      }

      if (usedBytes === null || freeBytes === null) {
        const rawFree = Math.max(0, Math.min(totalBytes, this.readFreeMem()))
        freeBytes = rawFree
        usedBytes = Math.max(0, totalBytes - rawFree)
        source = 'os-freemem'
      }

      const usedPercent = clampPercent((usedBytes / totalBytes) * 100)
      pushRing(this.memoryHistory, usedPercent, this.historyLimit)

      return {
        status: 'ready',
        totalBytes,
        usedBytes,
        freeBytes,
        usedPercent,
        source,
        history: [...this.memoryHistory]
      }
    } catch (error) {
      metricsLog.debug('Memory metrics sampling degraded', { error })
      return {
        status: 'degraded',
        totalBytes: 0,
        usedBytes: 0,
        freeBytes: 0,
        usedPercent: 0,
        source: 'os-freemem',
        history: [...this.memoryHistory],
        reasonCode: 'MEMORY_METRICS_FAILED',
        reasonMessageKey: 'corebox.widgets.degraded.memoryUnavailable'
      }
    }
  }

  private async sampleNetwork(sampledAt: number): Promise<HostNetworkSample> {
    let primaryInterface: string | null = null
    let localIp: string | null = null
    try {
      const addresses = this.readLocalIps()
      const primary = addresses[0]
      if (primary) {
        primaryInterface = primary.name
        localIp = primary.address
      }
    } catch {
      // Primary IP detection is optional; byte counters may still succeed.
    }

    const counters = await this.readNetworkCounters(primaryInterface)
    if (!counters) {
      return {
        status: 'degraded',
        rxBytesPerSec: 0,
        txBytesPerSec: 0,
        rxHistory: [...this.rxHistory],
        txHistory: [...this.txHistory],
        primaryInterface,
        localIp,
        reasonCode: 'NETWORK_COUNTERS_UNAVAILABLE',
        reasonMessageKey: 'corebox.widgets.degraded.networkCountersUnavailable'
      }
    }

    const resolvedInterface = counters.interfaceName ?? primaryInterface
    let rxBytesPerSec = 0
    let txBytesPerSec = 0

    if (this.prevNetCounters) {
      const elapsedMs = sampledAt - this.prevNetCounters.timestampMs
      if (elapsedMs > 0) {
        const rxDelta = counters.rxBytes - this.prevNetCounters.rxBytes
        const txDelta = counters.txBytes - this.prevNetCounters.txBytes
        const elapsedSec = elapsedMs / 1000
        rxBytesPerSec = rxDelta > 0 ? Math.round(rxDelta / elapsedSec) : 0
        txBytesPerSec = txDelta > 0 ? Math.round(txDelta / elapsedSec) : 0
      }
    }

    this.prevNetCounters = {
      timestampMs: sampledAt,
      rxBytes: counters.rxBytes,
      txBytes: counters.txBytes
    }

    pushRing(this.rxHistory, rxBytesPerSec, this.historyLimit)
    pushRing(this.txHistory, txBytesPerSec, this.historyLimit)

    return {
      status: 'ready',
      rxBytesPerSec,
      txBytesPerSec,
      rxHistory: [...this.rxHistory],
      txHistory: [...this.txHistory],
      primaryInterface: resolvedInterface,
      localIp
    }
  }

  private async readNetworkCounters(
    preferredInterface: string | null
  ): Promise<ParsedNetworkCounters | null> {
    try {
      if (this.platform === 'linux') {
        const content = await this.readFileFn('/proc/net/dev')
        return parseLinuxProcNetDevCounters(content, preferredInterface)
      }

      if (this.platform === 'darwin') {
        const { stdout } = await this.execFileFn('netstat', ['-ibn'], {
          timeout: COMMAND_TIMEOUT_MS,
          maxBuffer: COMMAND_MAX_BUFFER
        })
        return parseDarwinNetstatCounters(stdout, preferredInterface)
      }

      if (this.platform === 'win32') {
        const { stdout } = await this.execFileFn('netstat', ['-e'], {
          timeout: COMMAND_TIMEOUT_MS,
          maxBuffer: COMMAND_MAX_BUFFER,
          windowsHide: true
        })
        return parseWindowsNetstatECounters(stdout)
      }

      return null
    } catch {
      return null
    }
  }

  private getPeak(values: readonly number[]): number {
    if (values.length === 0) return 0
    let peak = 0
    for (const value of values) {
      if (value > peak) peak = value
    }
    return clampPercent(peak)
  }
}
