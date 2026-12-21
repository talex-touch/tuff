#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { buildPackagedOrchestrationSmokeReport } from './packaged-orchestration-smoke.mjs'

export const REQUIRED_GA_TARGETS = Object.freeze([
  { id: 'macos-arm64', platform: 'darwin', allowedArchs: ['arm64'], requireSigned: true },
  { id: 'windows', platform: 'win32', allowedArchs: ['x64', 'arm64'], requireSigned: true },
  { id: 'linux', platform: 'linux', allowedArchs: ['x64', 'arm64'], requireSigned: false }
])

const BUILD_SHA_PATTERN = /^[a-f0-9]{7,40}$/i

export function evaluateOrchestrationGaReadiness(submissions, options = {}) {
  const requireConsistentSha = options.requireConsistentSha !== false
  const blockingReasons = []
  const targetResults = {}
  const shas = new Set()

  for (const sub of Array.isArray(submissions) ? submissions : []) {
    if (sub?.platform === 'darwin' && sub?.arch === 'x64') {
      blockingReasons.push('RETIRED_DARWIN_X64_SUBMISSION_NOT_SUPPORTED')
    }
  }

  for (const target of REQUIRED_GA_TARGETS) {
    const match = (Array.isArray(submissions) ? submissions : []).find(
      (sub) => sub?.platform === target.platform && target.allowedArchs.includes(sub?.arch)
    )
    if (!match) {
      targetResults[target.id] = {
        passed: false,
        status: 'missing',
        failures: [`MISSING_TARGET_EVIDENCE:${target.id}`]
      }
      blockingReasons.push(`MISSING_TARGET_EVIDENCE:${target.id}`)
      continue
    }

    const report =
      match.suite === 'packaged-orchestration-smoke-e01-e25' && match.steps && match.matrix
        ? match
        : buildPackagedOrchestrationSmokeReport(match)

    const failures = []
    if (!BUILD_SHA_PATTERN.test(String(report.buildSha ?? ''))) {
      failures.push(`INVALID_BUILD_SHA:${target.id}:${String(report.buildSha)}`)
    } else {
      shas.add(String(report.buildSha).toLowerCase())
    }
    if (!report.version || report.version === '0.0.0') {
      failures.push(`MISSING_RELEASE_VERSION:${target.id}`)
    }
    if (target.requireSigned && report.signed !== true) {
      failures.push(`UNSIGNED_RELEASE_BUILD:${target.id}`)
    }
    if (typeof report.operator !== 'string' || report.operator.trim().length === 0) {
      failures.push(`MISSING_OPERATOR_SIGNOFF:${target.id}`)
    }
    if (!report.passed) {
      failures.push(`SMOKE_REPORT_FAILED:${target.id}`)
      for (const step of report.steps?.failedSteps ?? []) {
        failures.push(`STEP_FAILED:${target.id}:${step}`)
      }
      for (const cellId of report.matrix?.failedIds ?? []) {
        failures.push(`CELL_FAILED:${target.id}:${cellId}`)
      }
      for (const cellId of report.matrix?.pendingIds ?? []) {
        failures.push(`CELL_PENDING:${target.id}:${cellId}`)
      }
      for (const cellId of report.matrix?.missingIds ?? []) {
        failures.push(`CELL_MISSING:${target.id}:${cellId}`)
      }
    }

    targetResults[target.id] = {
      passed: failures.length === 0,
      status: failures.length === 0 ? 'pass' : 'fail',
      platform: report.platform,
      arch: report.arch,
      version: report.version,
      buildSha: report.buildSha,
      signed: report.signed,
      operator: report.operator,
      matrixPassedCount: report.matrix?.passedCount ?? 0,
      failures
    }
    blockingReasons.push(...failures)
  }

  if (requireConsistentSha && shas.size > 1) {
    blockingReasons.push(`INCONSISTENT_BUILD_SHAS:${Array.from(shas).sort().join(',')}`)
  }

  const gaReady = blockingReasons.length === 0
  return {
    schemaVersion: 1,
    gate: 'sessionOrchestration-ga-readiness',
    timestamp: options.timestamp ?? new Date().toISOString(),
    gaReady,
    recommendation: gaReady ? 'READY_FOR_GA_REVIEW' : 'HOLD_BETA_FALSE',
    targets: targetResults,
    blockingReasons
  }
}

function parseCliArgs(argv) {
  const args = { inputs: [], out: null, allowMixedSha: false }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--inputs' && argv[i + 1]) {
      args.inputs.push(...argv[++i].split(',').filter(Boolean))
    } else if (token === '--out' && argv[i + 1]) {
      args.out = argv[++i]
    } else if (token === '--allow-mixed-sha') {
      args.allowMixedSha = true
    }
  }
  return args
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.inputs.length === 0) {
    throw new Error('USAGE: provide --inputs <mac.json,win.json,linux.json> [--out <report.json>]')
  }
  const submissions = args.inputs.map((filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8')))
  const evaluation = evaluateOrchestrationGaReadiness(submissions, {
    requireConsistentSha: !args.allowMixedSha
  })
  const serialized = `${JSON.stringify(evaluation, null, 2)}\n`
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
    fs.writeFileSync(args.out, serialized, 'utf8')
  }
  process.stdout.write(serialized)
  if (!evaluation.gaReady) process.exitCode = 1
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
