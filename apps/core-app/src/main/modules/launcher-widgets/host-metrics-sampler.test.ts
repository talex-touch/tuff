import type { CpuInfo } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOST_METRICS_HISTORY_LIMIT,
  HostMetricsSampler,
  parseDarwinNetstatCounters,
  parseDarwinVmStatUsedBytes,
  parseLinuxProcMeminfoUsedBytes,
  parseLinuxProcNetDevCounters,
  parseWindowsNetstatECounters
} from './host-metrics-sampler'

function makeCpus(busy: number, idle: number, count = 4): CpuInfo[] {
  return Array.from({ length: count }, () => ({
    model: 'Test CPU',
    speed: 3200,
    times: {
      user: Math.round(busy * 0.7),
      nice: 0,
      sys: Math.round(busy * 0.3),
      idle,
      irq: 0
    }
  }))
}

const SAMPLE_VM_STAT = [
  'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages free:                                   200000.',
  'Pages active:                                 500000.',
  'Pages wired down:                             200000.',
  'Pages purgeable:                               10000.',
  'Anonymous pages:                              410000.',
  'Pages occupied by compressor:                 100000.'
].join('\n')

const SAMPLE_DARWIN_NETSTAT = [
  'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
  'lo0        16384 <Link#1>                          1000     0    9999999     1000     0    9999999     0',
  'en0        1500  <Link#14>   02:13:1c:1d:93:4e      500     0    1000000      300     0     500000     0',
  'en0        1500  fe80::1     fe80::1                500     -    1000000      300     -     500000     0',
  'en1        1500  <Link#10>   36:69:8b:82:3d:80       10     0      20000        5     0      10000     0'
].join('\n')

const SAMPLE_LINUX_MEMINFO = [
  'MemTotal:       16384000 kB',
  'MemFree:         2048000 kB',
  'MemAvailable:    6144000 kB'
].join('\n')

const SAMPLE_LINUX_NET_DEV = [
  'Inter-|   Receive                                                |  Transmit',
  ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
  '    lo: 9999999   100    0    0    0     0          0         0  9999999   100    0    0    0     0       0          0',
  '  eth0: 2048000   200    0    0    0     0          0         0  1024000   150    0    0    0     0       0          0',
  ' wlan0:  512000    50    0    0    0     0          0         0   256000    25    0    0    0     0       0          0'
].join('\n')

const SAMPLE_WINDOWS_NETSTAT_E = [
  'Interface Statistics',
  '',
  '                           Received            Sent',
  '',
  'Bytes                     123456789        98765432',
  'Unicast packets              100000           90000'
].join('\r\n')

describe('HostMetricsSampler parsers', () => {
  it('parses macOS vm_stat Activity Monitor memory used accurately', () => {
    const total = 32 * 1024 * 1024 * 1024
    const used = parseDarwinVmStatUsedBytes(SAMPLE_VM_STAT, total)
    // (410000 - 10000 + 200000 + 100000) * 16384 = 700000 * 16384
    expect(used).toBe(700_000 * 16_384)
  })

  it('parses macOS netstat -ibn preferring the primary non-loopback interface', () => {
    const preferred = parseDarwinNetstatCounters(SAMPLE_DARWIN_NETSTAT, 'en0')
    expect(preferred).toEqual({
      rxBytes: 1_000_000,
      txBytes: 500_000,
      interfaceName: 'en0'
    })

    const aggregated = parseDarwinNetstatCounters(SAMPLE_DARWIN_NETSTAT, null)
    expect(aggregated).toEqual({
      rxBytes: 1_020_000,
      txBytes: 510_000,
      interfaceName: 'en0'
    })
  })

  it('parses Linux /proc/meminfo and /proc/net/dev accurately', () => {
    const mem = parseLinuxProcMeminfoUsedBytes(SAMPLE_LINUX_MEMINFO, 0)
    expect(mem).toEqual({
      totalBytes: 16_384_000 * 1024,
      freeBytes: 6_144_000 * 1024,
      usedBytes: 10_240_000 * 1024
    })

    const net = parseLinuxProcNetDevCounters(SAMPLE_LINUX_NET_DEV, 'eth0')
    expect(net).toEqual({
      rxBytes: 2_048_000,
      txBytes: 1_024_000,
      interfaceName: 'eth0'
    })
  })

  it('parses Windows netstat -e counters', () => {
    expect(parseWindowsNetstatECounters(SAMPLE_WINDOWS_NETSTAT_E)).toEqual({
      rxBytes: 123_456_789,
      txBytes: 98_765_432
    })
  })
})

describe('HostMetricsSampler lifecycle & sampling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('maintains 0 active timers before acquire and immediately stops when refCount returns to 0', async () => {
    let nowMs = 10_000
    let cpuTick = 0
    const sampler = new HostMetricsSampler({
      platform: 'darwin',
      now: () => nowMs,
      readCpus: () => {
        cpuTick += 1
        return makeCpus(1000 * cpuTick, 1000 * cpuTick)
      },
      readTotalMem: () => 32 * 1024 ** 3,
      readFreeMem: () => 16 * 1024 ** 3,
      readLoadAvg: () => [2.0, 1.5, 1.0],
      readLocalIps: () => [{ name: 'en0', family: 'IPv4', address: '192.168.1.10' }],
      execFileFn: async (cmd) => ({
        stdout: cmd === 'vm_stat' ? SAMPLE_VM_STAT : SAMPLE_DARWIN_NETSTAT,
        stderr: ''
      })
    })

    expect(sampler.getRefCount()).toBe(0)
    expect(sampler.getActiveTimerCount()).toBe(0)

    const listenerA = vi.fn()
    const listenerB = vi.fn()

    const releaseA = sampler.acquire(listenerA)
    expect(sampler.getRefCount()).toBe(1)
    expect(sampler.getActiveTimerCount()).toBe(1)

    const releaseB = sampler.acquire(listenerB)
    expect(sampler.getRefCount()).toBe(2)
    expect(sampler.getActiveTimerCount()).toBe(1)

    // Let immediate sample settle
    await vi.advanceTimersByTimeAsync(0)
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(1)

    // Calling releaseA twice must be idempotent and NOT release B's lease
    releaseA()
    releaseA()
    expect(sampler.getRefCount()).toBe(1)
    expect(sampler.getActiveTimerCount()).toBe(1)

    nowMs += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(2)

    releaseB()
    expect(sampler.getRefCount()).toBe(0)
    expect(sampler.getActiveTimerCount()).toBe(0)

    // Advancing time after release must NOT invoke listeners or run more ticks
    nowMs += 5_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(listenerB).toHaveBeenCalledTimes(2)
    expect(sampler.getActiveTimerCount()).toBe(0)
  })

  it('computes CPU delta, memory usage, and network byte/sec delta while capping history at 61 samples', async () => {
    let nowMs = 1_000
    let busyTotal = 1_000
    let idleTotal = 1_000
    let rxBytes = 10_000
    let txBytes = 5_000

    const sampler = new HostMetricsSampler({
      platform: 'linux',
      now: () => nowMs,
      readCpus: () => makeCpus(busyTotal, idleTotal, 4),
      readTotalMem: () => 16_384_000 * 1024,
      readFreeMem: () => 4_096_000 * 1024,
      readLoadAvg: () => [1.0, 0.8, 0.5],
      readLocalIps: () => [{ name: 'eth0', family: 'IPv4', address: '10.0.0.5' }],
      readFileFn: async (filePath) => {
        if (filePath === '/proc/meminfo') return SAMPLE_LINUX_MEMINFO
        if (filePath === '/proc/net/dev') {
          return [
            'Inter-| Receive | Transmit',
            ' face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed',
            `  eth0: ${rxBytes} 10 0 0 0 0 0 0 ${txBytes} 10 0 0 0 0 0 0`
          ].join('\n')
        }
        throw new Error(`Unexpected read: ${filePath}`)
      }
    })

    const first = await sampler.sampleOnce()
    expect(first.cpu.status).toBe('ready')
    expect(first.memory.status).toBe('ready')
    expect(first.memory.source).toBe('proc-meminfo')
    expect(first.memory.usedPercent).toBe(62.5)
    expect(first.network.status).toBe('ready')
    expect(first.network.rxBytesPerSec).toBe(0)
    expect(first.network.txBytesPerSec).toBe(0)
    expect(first.network.primaryInterface).toBe('eth0')
    expect(first.network.localIp).toBe('10.0.0.5')

    // Tick 2: +1s, CPU 75% busy (300 busy / 100 idle), +100 KB/s rx, +50 KB/s tx
    nowMs += 1_000
    busyTotal += 300
    idleTotal += 100
    rxBytes += 102_400
    txBytes += 51_200

    const second = await sampler.sampleOnce()
    expect(second.cpu.usagePercent).toBe(75)
    expect(second.network.rxBytesPerSec).toBe(102_400)
    expect(second.network.txBytesPerSec).toBe(51_200)

    // Drive 70 more samples and verify ring buffer caps strictly at 61
    for (let i = 0; i < 70; i += 1) {
      nowMs += 1_000
      busyTotal += 100
      idleTotal += 100
      rxBytes += 1_000
      txBytes += 500
      await sampler.sampleOnce()
    }

    const latest = sampler.getLastSnapshot()!
    expect(latest.cpu.history.length).toBe(HOST_METRICS_HISTORY_LIMIT)
    expect(latest.memory.history.length).toBe(HOST_METRICS_HISTORY_LIMIT)
    expect(latest.network.rxHistory.length).toBe(HOST_METRICS_HISTORY_LIMIT)
    expect(latest.network.txHistory.length).toBe(HOST_METRICS_HISTORY_LIMIT)
  })

  it('honestly degrades network metrics when counters fail while keeping CPU & memory healthy', async () => {
    const sampler = new HostMetricsSampler({
      platform: 'darwin',
      now: () => 5_000,
      readCpus: () => makeCpus(400, 600, 8),
      readTotalMem: () => 16 * 1024 ** 3,
      readFreeMem: () => 8 * 1024 ** 3,
      readLoadAvg: () => [2.0, 2.0, 2.0],
      readLocalIps: () => [{ name: 'en0', family: 'IPv4', address: '192.168.1.2' }],
      execFileFn: async (cmd) => {
        if (cmd === 'vm_stat') {
          return { stdout: SAMPLE_VM_STAT, stderr: '' }
        }
        throw new Error('EACCES netstat blocked')
      }
    })

    const snapshot = await sampler.sampleOnce()
    expect(snapshot.cpu.status).toBe('ready')
    expect(snapshot.memory.status).toBe('ready')
    expect(snapshot.network.status).toBe('degraded')
    expect(snapshot.network.reasonCode).toBe('NETWORK_COUNTERS_UNAVAILABLE')
    expect(snapshot.network.reasonMessageKey).toBe(
      'corebox.widgets.degraded.networkCountersUnavailable'
    )
    expect(snapshot.network.primaryInterface).toBe('en0')
    expect(snapshot.network.localIp).toBe('192.168.1.2')
  })

  it('falls back cleanly to os-freemem on macOS when vm_stat fails', async () => {
    const sampler = new HostMetricsSampler({
      platform: 'darwin',
      readCpus: () => makeCpus(200, 800, 4),
      readTotalMem: () => 16_000,
      readFreeMem: () => 4_000,
      readLoadAvg: () => [0.5, 0.5, 0.5],
      readLocalIps: () => [],
      execFileFn: async () => {
        throw new Error('ENOENT')
      }
    })

    const snapshot = await sampler.sampleOnce()
    expect(snapshot.memory.status).toBe('ready')
    expect(snapshot.memory.source).toBe('os-freemem')
    expect(snapshot.memory.usedBytes).toBe(12_000)
    expect(snapshot.memory.usedPercent).toBe(75)
  })
})
