import type { DownloadConfig, NetworkStatus } from '@talex-touch/utils'
import { describe, expect, it } from 'vitest'
import type { NetworkMonitor } from './network-monitor'
import { ConcurrencyAdjuster } from './concurrency-adjuster'

function createAdjuster(speed: number, stability = 0.7, maxConcurrent = 6): ConcurrencyAdjuster {
  const config = {
    concurrency: {
      maxConcurrent,
      autoAdjust: true,
      networkAware: true,
      priorityBased: false
    }
  } as DownloadConfig
  const monitor = {
    getCurrentStatus: (): NetworkStatus => ({
      speed,
      stability,
      latency: 20,
      recommendedConcurrency: maxConcurrent
    })
  } as unknown as NetworkMonitor
  return new ConcurrencyAdjuster(config, monitor)
}

describe('ConcurrencyAdjuster network speed tiers', () => {
  it('applies the < 512KB/s tier (0.5x) separately from the < 1MB/s tier (0.7x)', () => {
    const verySlow = createAdjuster(256 * 1024, 0.7, 6)
    const slow = createAdjuster(768 * 1024, 0.7, 6)

    // Base 6 * 0.5 = 3 vs Base 6 * 0.7 = 4 (with stability 0.7 -> 1.0x multiplier)
    expect(verySlow.calculateRecommendedConcurrency()).toBe(3)
    expect(slow.calculateRecommendedConcurrency()).toBe(4)
  })

  it('scales up on fast stable links and stays within [1, 10]', () => {
    const fast = createAdjuster(15 * 1024 * 1024, 0.9, 6)
    expect(fast.adjustConcurrency()).toBe(10)
    expect(fast.getCurrentConcurrency()).toBe(10)
  })
})
