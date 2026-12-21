import { describe, expect, it } from 'vitest'
import {
  evaluatePackagedSoakEnergyGate,
  evaluateR12SearchDaemonPromotion,
  evaluateR13PowermetricsEnergy,
  evaluateR3LargeDirReconcile,
  evaluateR9AuxMirrorRetirement,
  parsePowermetricsSummary
} from './packaged-soak-energy-gate.mjs'

describe('packaged large-dir/energy soak gate (R3 / R9 / R12 / R13 - L117)', () => {
  it('passes when R3 100k reconcile, R9 cross-OS split parity, R12 daemon soak, and R13 powermetrics meet all thresholds', () => {
    const rawPowermetricsText = [
      'sample=1 cpu_percent=0.18 energy_impact=1.4 idle_wakeups_per_sec=6',
      'sample=2 cpu_percent=0.22 energy_impact=1.6 idle_wakeups_per_sec=8',
      'sample=3 cpu_percent=0.15 energy_impact=1.2 idle_wakeups_per_sec=5',
      'sample=4 cpu_percent=0.31 energy_impact=1.9 idle_wakeups_per_sec=9',
      'sample=5 cpu_percent=0.19 energy_impact=1.5 idle_wakeups_per_sec=7'
    ].join('\n')

    const parsed = parsePowermetricsSummary(rawPowermetricsText)
    expect(parsed.sampleCount).toBe(5)
    expect(parsed.medianIdleCpuPercent).toBeLessThan(1.0)

    const report = evaluatePackagedSoakEnergyGate({
      r3: {
        fileCount: 120_000,
        initialFdCount: 28,
        peakFdCount: 64,
        finalFdCount: 29,
        peakHeapMiB: 142,
        sqliteBusyCount: 0,
        parityOk: true
      },
      r9: {
        platformRuns: {
          'darwin-arm64': { passedCases: 62, totalCases: 62 },
          linux: { passedCases: 62, totalCases: 62 },
          win32: { passedCases: 62, totalCases: 62 }
        },
        devLaunchIsolatedSplitPassed: true,
        libsqlOwnerRegistryActive: true,
        auxMirrorDivergenceCount: 0
      },
      r12: {
        soakDurationSec: 1800,
        crashCount: 0,
        unhandledRestartCount: 0,
        queryP95LatencyMs: 32,
        peakRssMiB: 112,
        fallbackCount: 0
      },
      r13: {
        durationSeconds: 1800,
        rawPowermetricsText,
        baselineEnergyImpactMedian: 1.5
      }
    })

    expect(report.passed).toBe(true)
    expect(report.failedChecks).toEqual([])
    expect(report.checks.r9.auxMirrorRetirable).toBe(true)
    expect(report.checks.r12.readyForDefaultOn).toBe(true)
  })

  it('fails closed on FD leak, SQLITE_BUSY, incomplete cross-OS split, daemon crash, or >1% idle CPU / energy regression', () => {
    const r3Fail = evaluateR3LargeDirReconcile({
      fileCount: 50_000,
      initialFdCount: 20,
      peakFdCount: 310,
      finalFdCount: 45,
      peakHeapMiB: 320,
      sqliteBusyCount: 2,
      parityOk: false
    })
    expect(r3Fail.passed).toBe(false)
    expect(r3Fail.failures.length).toBeGreaterThanOrEqual(5)

    const r9Fail = evaluateR9AuxMirrorRetirement({
      platformRuns: {
        'darwin-arm64': { passedCases: 62, totalCases: 62 },
        linux: { passedCases: 60, totalCases: 62 }
      },
      devLaunchIsolatedSplitPassed: false,
      libsqlOwnerRegistryActive: true,
      auxMirrorDivergenceCount: 3
    })
    expect(r9Fail.passed).toBe(false)
    expect(r9Fail.auxMirrorRetirable).toBe(false)

    const r12Fail = evaluateR12SearchDaemonPromotion({
      soakDurationSec: 600,
      crashCount: 1,
      unhandledRestartCount: 1,
      queryP95LatencyMs: 120,
      peakRssMiB: 240,
      fallbackCount: 2
    })
    expect(r12Fail.passed).toBe(false)
    expect(r12Fail.readyForDefaultOn).toBe(false)

    const r13Fail = evaluateR13PowermetricsEnergy({
      durationSeconds: 1800,
      medianIdleCpuPercent: 1.8,
      p95IdleCpuPercent: 4.5,
      energyImpactMedian: 6.2,
      idleWakeupsPerSec: 40,
      baselineEnergyImpactMedian: 2.0
    })
    expect(r13Fail.passed).toBe(false)
    expect(r13Fail.failures.some((f: string) => f.startsWith('R13_MEDIAN_IDLE_CPU_EXCEEDED'))).toBe(
      true
    )
    expect(r13Fail.failures.some((f: string) => f.startsWith('R13_ENERGY_REGRESSION'))).toBe(true)
  })
})
