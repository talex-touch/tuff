#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const SOAK_ENERGY_THRESHOLDS = Object.freeze({
  r3MinFiles: 100_000,
  r3MaxPeakFdCount: 256,
  r3MaxFdLeakDelta: 4,
  r3MaxPeakHeapMiB: 256,
  r9MinSplitCases: 62,
  r12MinSoakDurationSec: 1800,
  r12MaxQueryP95Ms: 80,
  r12MaxPeakRssMiB: 180,
  r13MinSoakDurationSec: 1800,
  r13MaxMedianIdleCpuPct: 1.0,
  r13MaxP95IdleCpuPct: 3.0,
  r13MaxEnergyImpactMedian: 5.0,
  r13MaxIdleWakeupsPerSec: 25,
  r13MaxBaselineRegressionRatio: 0.15
})

function median(values) {
  const nums = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b)
  if (nums.length === 0) return null
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 === 0 ? (nums[mid - 1] + nums[mid]) / 2 : nums[mid]
}

function p95(values) {
  const nums = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b)
  if (nums.length === 0) return null
  const idx = Math.max(0, Math.min(nums.length - 1, Math.ceil(0.95 * nums.length) - 1))
  return nums[idx]
}

/**
 * Evaluates R3 100k+ large-directory packaged reconcile FD/heap/SQLite bounds.
 */
export function evaluateR3LargeDirReconcile(evidence, thresholds = SOAK_ENERGY_THRESHOLDS) {
  const failures = []
  const fileCount = Number(evidence?.fileCount ?? 0)
  const initialFdCount = Number(evidence?.initialFdCount ?? 0)
  const peakFdCount = Number(evidence?.peakFdCount ?? 0)
  const finalFdCount = Number(evidence?.finalFdCount ?? 0)
  const fdLeakDelta = finalFdCount - initialFdCount
  const peakHeapMiB = Number(evidence?.peakHeapMiB ?? 0)
  const sqliteBusyCount = Number(evidence?.sqliteBusyCount ?? -1)
  const parityOk = evidence?.parityOk === true

  if (!Number.isFinite(fileCount) || fileCount < thresholds.r3MinFiles) {
    failures.push(`R3_FILE_COUNT_BELOW_MIN:${fileCount}<${thresholds.r3MinFiles}`)
  }
  if (!Number.isFinite(peakFdCount) || peakFdCount > thresholds.r3MaxPeakFdCount) {
    failures.push(`R3_PEAK_FD_EXCEEDED:${peakFdCount}>${thresholds.r3MaxPeakFdCount}`)
  }
  if (!Number.isFinite(fdLeakDelta) || fdLeakDelta > thresholds.r3MaxFdLeakDelta) {
    failures.push(`R3_FD_LEAK_DETECTED:${fdLeakDelta}>${thresholds.r3MaxFdLeakDelta}`)
  }
  if (
    !Number.isFinite(peakHeapMiB) ||
    peakHeapMiB <= 0 ||
    peakHeapMiB > thresholds.r3MaxPeakHeapMiB
  ) {
    failures.push(`R3_PEAK_HEAP_EXCEEDED:${peakHeapMiB}>${thresholds.r3MaxPeakHeapMiB}`)
  }
  if (sqliteBusyCount !== 0) {
    failures.push(`R3_SQLITE_BUSY_NONZERO:${sqliteBusyCount}`)
  }
  if (!parityOk) {
    failures.push('R3_RECONCILE_PARITY_FAILED')
  }

  return {
    passed: failures.length === 0,
    fileCount,
    peakFdCount,
    fdLeakDelta,
    peakHeapMiB,
    sqliteBusyCount,
    parityOk,
    failures
  }
}

/**
 * Evaluates R9 cross-OS split-write parity & auxiliary compatibility mirror retirement eligibility.
 */
export function evaluateR9AuxMirrorRetirement(evidence, thresholds = SOAK_ENERGY_THRESHOLDS) {
  const failures = []
  const requiredTargets = ['darwin-arm64', 'linux', 'win32']
  const runs = evidence?.platformRuns ?? {}
  const targetSummary = {}

  for (const target of requiredTargets) {
    const run = runs[target]
    if (!run) {
      failures.push(`R9_MISSING_PLATFORM_SPLIT_RUN:${target}`)
      targetSummary[target] = { passed: false, status: 'missing' }
      continue
    }
    const passedCases = Number(run.passedCases ?? 0)
    const totalCases = Number(run.totalCases ?? 0)
    const ok = totalCases >= thresholds.r9MinSplitCases && passedCases === totalCases
    if (!ok) {
      failures.push(`R9_SPLIT_PARITY_INCOMPLETE:${target}:${passedCases}/${totalCases}`)
    }
    targetSummary[target] = { passed: ok, passedCases, totalCases }
  }

  if (evidence?.devLaunchIsolatedSplitPassed !== true) {
    failures.push('R9_DEV_LAUNCH_SPLIT_NOT_VERIFIED')
  }
  if (evidence?.libsqlOwnerRegistryActive !== true) {
    failures.push('R9_LIBSQL_OWNER_REGISTRY_INACTIVE')
  }
  const divergence = Number(evidence?.auxMirrorDivergenceCount ?? -1)
  if (divergence !== 0) {
    failures.push(`R9_AUX_MIRROR_DIVERGENCE:${divergence}`)
  }

  const auxMirrorRetirable = failures.length === 0
  return {
    passed: auxMirrorRetirable,
    auxMirrorRetirable,
    targetSummary,
    auxMirrorDivergenceCount: divergence,
    failures
  }
}

/**
 * Evaluates R12 `tuff-helper` / `utilityProcess` search kernel default-on promotion readiness.
 */
export function evaluateR12SearchDaemonPromotion(evidence, thresholds = SOAK_ENERGY_THRESHOLDS) {
  const failures = []
  const durationSec = Number(evidence?.soakDurationSec ?? 0)
  const crashCount = Number(evidence?.crashCount ?? -1)
  const unhandledRestartCount = Number(evidence?.unhandledRestartCount ?? -1)
  const queryP95LatencyMs = Number(evidence?.queryP95LatencyMs ?? Number.POSITIVE_INFINITY)
  const peakRssMiB = Number(evidence?.peakRssMiB ?? Number.POSITIVE_INFINITY)
  const fallbackCount = Number(evidence?.fallbackCount ?? -1)

  if (durationSec < thresholds.r12MinSoakDurationSec) {
    failures.push(`R12_SOAK_TOO_SHORT:${durationSec}<${thresholds.r12MinSoakDurationSec}`)
  }
  if (crashCount !== 0) failures.push(`R12_CRASH_COUNT_NONZERO:${crashCount}`)
  if (unhandledRestartCount !== 0) {
    failures.push(`R12_UNHANDLED_RESTARTS:${unhandledRestartCount}`)
  }
  if (!Number.isFinite(queryP95LatencyMs) || queryP95LatencyMs > thresholds.r12MaxQueryP95Ms) {
    failures.push(`R12_QUERY_P95_EXCEEDED:${queryP95LatencyMs}>${thresholds.r12MaxQueryP95Ms}`)
  }
  if (!Number.isFinite(peakRssMiB) || peakRssMiB > thresholds.r12MaxPeakRssMiB) {
    failures.push(`R12_PEAK_RSS_EXCEEDED:${peakRssMiB}>${thresholds.r12MaxPeakRssMiB}`)
  }
  if (fallbackCount !== 0) failures.push(`R12_FALLBACK_COUNT_NONZERO:${fallbackCount}`)

  const readyForDefaultOn = failures.length === 0
  return {
    passed: readyForDefaultOn,
    readyForDefaultOn,
    soakDurationSec: durationSec,
    crashCount,
    queryP95LatencyMs,
    peakRssMiB,
    failures
  }
}

/**
 * Parses macOS `powermetrics` task/process lines into structured CPU%, wakeups/s, and Energy Impact samples.
 */
export function parsePowermetricsSummary(rawText) {
  const cpuSamples = []
  const energyImpactSamples = []
  const wakeupSamples = []

  for (const line of String(rawText ?? '').split(/\r?\n/)) {
    const cpuMatch = line.match(/cpu_percent\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i)
    if (cpuMatch) cpuSamples.push(Number(cpuMatch[1]))
    const energyMatch = line.match(/energy_impact\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i)
    if (energyMatch) energyImpactSamples.push(Number(energyMatch[1]))
    const wakeMatch = line.match(/idle_wakeups(?:_per_sec)?\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i)
    if (wakeMatch) wakeupSamples.push(Number(wakeMatch[1]))
  }

  return {
    sampleCount: Math.max(cpuSamples.length, energyImpactSamples.length, wakeupSamples.length),
    medianIdleCpuPercent: median(cpuSamples),
    p95IdleCpuPercent: p95(cpuSamples),
    energyImpactMedian: median(energyImpactSamples),
    idleWakeupsPerSecMedian: median(wakeupSamples)
  }
}

/**
 * Evaluates R13 `powermetrics` sustained idle CPU (<1%) and Energy Impact gate.
 */
export function evaluateR13PowermetricsEnergy(evidence, thresholds = SOAK_ENERGY_THRESHOLDS) {
  const failures = []
  const parsed =
    typeof evidence?.rawPowermetricsText === 'string'
      ? parsePowermetricsSummary(evidence.rawPowermetricsText)
      : null

  const durationSec = Number(evidence?.durationSeconds ?? 0)
  const medianIdleCpuPercent =
    evidence?.medianIdleCpuPercent ?? parsed?.medianIdleCpuPercent ?? Number.POSITIVE_INFINITY
  const p95IdleCpuPercent =
    evidence?.p95IdleCpuPercent ?? parsed?.p95IdleCpuPercent ?? Number.POSITIVE_INFINITY
  const energyImpactMedian =
    evidence?.energyImpactMedian ?? parsed?.energyImpactMedian ?? Number.POSITIVE_INFINITY
  const idleWakeupsPerSec =
    evidence?.idleWakeupsPerSec ?? parsed?.idleWakeupsPerSecMedian ?? Number.POSITIVE_INFINITY

  if (durationSec < thresholds.r13MinSoakDurationSec) {
    failures.push(`R13_DURATION_TOO_SHORT:${durationSec}<${thresholds.r13MinSoakDurationSec}`)
  }
  if (
    !Number.isFinite(medianIdleCpuPercent) ||
    medianIdleCpuPercent >= thresholds.r13MaxMedianIdleCpuPct
  ) {
    failures.push(
      `R13_MEDIAN_IDLE_CPU_EXCEEDED:${medianIdleCpuPercent}>=${thresholds.r13MaxMedianIdleCpuPct}`
    )
  }
  if (!Number.isFinite(p95IdleCpuPercent) || p95IdleCpuPercent >= thresholds.r13MaxP95IdleCpuPct) {
    failures.push(
      `R13_P95_IDLE_CPU_EXCEEDED:${p95IdleCpuPercent}>=${thresholds.r13MaxP95IdleCpuPct}`
    )
  }
  if (
    !Number.isFinite(energyImpactMedian) ||
    energyImpactMedian > thresholds.r13MaxEnergyImpactMedian
  ) {
    failures.push(
      `R13_ENERGY_IMPACT_EXCEEDED:${energyImpactMedian}>${thresholds.r13MaxEnergyImpactMedian}`
    )
  }
  if (
    !Number.isFinite(idleWakeupsPerSec) ||
    idleWakeupsPerSec > thresholds.r13MaxIdleWakeupsPerSec
  ) {
    failures.push(
      `R13_IDLE_WAKEUPS_EXCEEDED:${idleWakeupsPerSec}>${thresholds.r13MaxIdleWakeupsPerSec}`
    )
  }

  const baselineEnergy = evidence?.baselineEnergyImpactMedian
  if (typeof baselineEnergy === 'number' && Number.isFinite(baselineEnergy) && baselineEnergy > 0) {
    const regressionRatio = (energyImpactMedian - baselineEnergy) / baselineEnergy
    if (regressionRatio > thresholds.r13MaxBaselineRegressionRatio) {
      failures.push(
        `R13_ENERGY_REGRESSION:${(regressionRatio * 100).toFixed(1)}%>${(thresholds.r13MaxBaselineRegressionRatio * 100).toFixed(0)}%`
      )
    }
  }

  return {
    passed: failures.length === 0,
    durationSeconds: durationSec,
    medianIdleCpuPercent,
    p95IdleCpuPercent,
    energyImpactMedian,
    idleWakeupsPerSec,
    failures
  }
}

export function evaluatePackagedSoakEnergyGate(input) {
  const r3 = evaluateR3LargeDirReconcile(input.r3)
  const r9 = evaluateR9AuxMirrorRetirement(input.r9)
  const r12 = evaluateR12SearchDaemonPromotion(input.r12)
  const r13 = evaluateR13PowermetricsEnergy(input.r13)

  const checks = { r3, r9, r12, r13 }
  const failedChecks = Object.entries(checks)
    .filter(([, result]) => !result.passed)
    .map(([name]) => name)

  return {
    schemaVersion: 1,
    gate: 'packaged-soak-energy-r3-r9-r12-r13',
    timestamp: input.timestamp ?? new Date().toISOString(),
    passed: failedChecks.length === 0,
    failedChecks,
    checks
  }
}

function parseCliArgs(argv) {
  const args = { input: null, out: null }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--input' && argv[i + 1]) args.input = argv[++i]
    else if (token === '--out' && argv[i + 1]) args.out = argv[++i]
  }
  return args
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (!args.input) {
    throw new Error('USAGE: provide --input <soak-evidence.json> [--out <report.json>]')
  }
  const input = JSON.parse(fs.readFileSync(args.input, 'utf8'))
  const report = evaluatePackagedSoakEnergyGate(input)
  const serialized = `${JSON.stringify(report, null, 2)}\n`
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
    fs.writeFileSync(args.out, serialized, 'utf8')
  }
  process.stdout.write(serialized)
  if (!report.passed) process.exitCode = 1
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
