#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const E01_TO_E25_IDS = Object.freeze(
  Array.from({ length: 25 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`)
)

export const REQUIRED_CLI_WARM_POOL_EXECUTORS = Object.freeze(['pi', 'claude', 'codex', 'omp'])

export async function isTcpPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host })
    const done = (listening) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(listening)
    }
    socket.setTimeout(300)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

export async function checkSharedMachineOrchestrationSafety(options = {}) {
  const vitePort = options.vitePort ?? 5173
  const viteListening =
    options.checkPortListening !== undefined
      ? await options.checkPortListening(vitePort)
      : await isTcpPortListening(vitePort)

  const processList =
    options.processListText !== undefined
      ? options.processListText
      : (() => {
          try {
            return execFileSync('ps', ['-ax', '-o', 'command='], {
              encoding: 'utf8',
              timeout: 2000
            })
          } catch {
            return ''
          }
        })()

  const defaultProfileActive =
    /Electron Helper.*--user-data-dir=[^\n]*@talex-touch\/core-app/i.test(processList)
  const reasons = []
  if (viteListening) reasons.push(`VITE_DEV_PORT_${vitePort}_ACTIVE`)
  if (defaultProfileActive) reasons.push('DEFAULT_CORE_APP_PROFILE_ACTIVE')

  return {
    safeToLaunchElectron: reasons.length === 0,
    viteListening,
    defaultProfileActive,
    reasons
  }
}

export function createIsolatedSmokeProfile(prefix = 'tuff-orchestration-smoke-') {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const evidencePath = path.join(userDataDir, 'orchestration-smoke-evidence.json')
  return {
    userDataDir,
    evidencePath,
    cleanup: () => {
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  }
}

export function evaluateOrchestrationSmokeSteps(steps) {
  const s1 = steps?.step1Settings ?? {}
  const s1Failures = []
  if (s1.flagPersisted !== true) s1Failures.push('SESSION_ORCHESTRATION_FLAG_NOT_PERSISTED')
  if (s1.defaultLeadExecutor !== 'default-pi')
    s1Failures.push(`UNEXPECTED_DEFAULT_LEAD:${String(s1.defaultLeadExecutor)}`)
  if (Number(s1.maxConcurrentChildren) < 1) s1Failures.push('INVALID_MAX_CONCURRENT_CHILDREN')
  if (Number(s1.maxAutoTurnsWithoutHuman) < 1) s1Failures.push('INVALID_MAX_AUTO_TURNS')

  const s2 = steps?.step2WarmPools ?? {}
  const s2Failures = []
  const executors = s2.executors ?? {}
  for (const execId of REQUIRED_CLI_WARM_POOL_EXECUTORS) {
    const info = executors[execId]
    if (!info || info.multiTurnPassed !== true) {
      s2Failures.push(`WARM_POOL_MULTI_TURN_FAILED:${execId}`)
    }
    if (Number(info?.unexpectedRespawns ?? 0) > 0) {
      s2Failures.push(`WARM_POOL_UNEXPECTED_RESPAWN:${execId}:${info.unexpectedRespawns}`)
    }
  }

  const s3 = steps?.step3Delegation ?? {}
  const s3Failures = []
  if (Number(s3.subtaskCount ?? 0) < 2) s3Failures.push('DELEGATION_SUBTASK_COUNT_LT_2')
  if (s3.isolatedWorktreesVerified !== true) s3Failures.push('WORKTREE_ISOLATION_FAILED')
  if (s3.sidebarTreeRendered !== true) s3Failures.push('SIDEBAR_CHILD_TREE_NOT_RENDERED')
  if (s3.liveDelegationCardUpdated !== true) s3Failures.push('INLINE_DELEGATION_CARD_STALE')
  if (s3.worktreeDiffDrawerRendered !== true) s3Failures.push('WORKTREE_DIFF_DRAWER_FAILED')
  if (s3.parentSynthesisStreamed !== true) s3Failures.push('PARENT_SYNTHESIS_MISSING')

  const s4 = steps?.step4InteractiveAndRecovery ?? {}
  const s4Failures = []
  if (s4.workerAskPausedAndResumed !== true) s4Failures.push('WORKER_ASK_PAUSE_RESUME_FAILED')
  if (s4.toolGatewayConfirmationResolved !== true) s4Failures.push('TOOL_GATEWAY_CONFIRM_FAILED')
  if (s4.herdrTakeoverHandedOff !== true) s4Failures.push('HERDR_HANDED_OFF_FAILED')
  if (s4.reconcileOnStartupPassed !== true) s4Failures.push('RECONCILE_ON_STARTUP_FAILED')
  if (Number(s4.stuckTasksAfterRestart ?? -1) !== 0)
    s4Failures.push(`STUCK_TASKS_AFTER_RESTART:${s4.stuckTasksAfterRestart}`)
  if (Number(s4.duplicateDispatches ?? -1) !== 0)
    s4Failures.push(`DUPLICATE_DISPATCHES:${s4.duplicateDispatches}`)
  if (Number(s4.sqliteBusyCount ?? -1) !== 0)
    s4Failures.push(`SQLITE_BUSY_ERRORS:${s4.sqliteBusyCount}`)
  if (Number(s4.orphanProcessCount ?? -1) !== 0)
    s4Failures.push(`ORPHAN_PROCESSES:${s4.orphanProcessCount}`)

  const s5 = steps?.step5CloudSyncIsolation ?? {}
  const s5Failures = []
  if (Number(s5.leakedInternalMessages ?? -1) !== 0)
    s5Failures.push(`CLOUD_SYNC_LEAKED_INTERNAL_MESSAGES:${s5.leakedInternalMessages}`)
  if (Number(s5.leakedWorkerSessions ?? -1) !== 0)
    s5Failures.push(`CLOUD_SYNC_LEAKED_WORKER_SESSIONS:${s5.leakedWorkerSessions}`)
  if (Number(s5.leakedHandoffMetadata ?? -1) !== 0)
    s5Failures.push(`CLOUD_SYNC_LEAKED_HANDOFF_METADATA:${s5.leakedHandoffMetadata}`)

  const results = {
    step1Settings: { passed: s1Failures.length === 0, failures: s1Failures },
    step2WarmPools: { passed: s2Failures.length === 0, failures: s2Failures },
    step3Delegation: { passed: s3Failures.length === 0, failures: s3Failures },
    step4InteractiveAndRecovery: { passed: s4Failures.length === 0, failures: s4Failures },
    step5CloudSyncIsolation: { passed: s5Failures.length === 0, failures: s5Failures }
  }
  const failedSteps = Object.entries(results)
    .filter(([, r]) => !r.passed)
    .map(([k]) => k)

  return {
    passed: failedSteps.length === 0,
    failedSteps,
    steps: results
  }
}

export function validateE01ToE25Matrix(cells) {
  const byId = new Map()
  const duplicates = []
  const invalidStatuses = []
  for (const cell of Array.isArray(cells) ? cells : []) {
    const id = String(cell?.id ?? '')
    if (!E01_TO_E25_IDS.includes(id)) {
      invalidStatuses.push(`UNKNOWN_CELL_ID:${id}`)
      continue
    }
    if (byId.has(id)) {
      duplicates.push(id)
      continue
    }
    const status = cell?.status
    if (status !== 'pass' && status !== 'fail' && status !== 'pending') {
      invalidStatuses.push(`INVALID_STATUS:${id}:${String(status)}`)
      continue
    }
    byId.set(id, { id, status, note: typeof cell.note === 'string' ? cell.note : '' })
  }

  const missingIds = E01_TO_E25_IDS.filter((id) => !byId.has(id))
  const failedIds = Array.from(byId.values())
    .filter((c) => c.status === 'fail')
    .map((c) => c.id)
  const pendingIds = Array.from(byId.values())
    .filter((c) => c.status === 'pending')
    .map((c) => c.id)
  const passedCount = Array.from(byId.values()).filter((c) => c.status === 'pass').length

  return {
    passed:
      missingIds.length === 0 &&
      duplicates.length === 0 &&
      invalidStatuses.length === 0 &&
      failedIds.length === 0 &&
      pendingIds.length === 0 &&
      passedCount === 25,
    totalCells: 25,
    passedCount,
    missingIds,
    failedIds,
    pendingIds,
    duplicates,
    invalidStatuses
  }
}

export function buildPackagedOrchestrationSmokeReport(input) {
  const stepEvaluation = evaluateOrchestrationSmokeSteps(input.steps)
  const matrixValidation = validateE01ToE25Matrix(input.matrixCells)

  const passed = stepEvaluation.passed && matrixValidation.passed
  return {
    schemaVersion: 1,
    suite: 'packaged-orchestration-smoke-e01-e25',
    timestamp: input.timestamp ?? new Date().toISOString(),
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    version: input.version ?? '0.0.0',
    buildSha: input.buildSha ?? 'unknown',
    signed: Boolean(input.signed),
    operator: input.operator ?? null,
    passed,
    steps: stepEvaluation,
    matrix: matrixValidation
  }
}

async function runPackagedOrchestrationBinary(appBundle, timeoutMs = 120_000) {
  const safety = await checkSharedMachineOrchestrationSafety()
  if (!safety.safeToLaunchElectron) {
    throw new Error(`SHARED_MACHINE_BLOCKED:${safety.reasons.join(',')}`)
  }
  if (!fs.existsSync(appBundle)) {
    throw new Error(`APP_BUNDLE_NOT_FOUND:${appBundle}`)
  }
  const profile = createIsolatedSmokeProfile()
  try {
    const executable =
      process.platform === 'darwin' && appBundle.endsWith('.app')
        ? path.join(appBundle, 'Contents', 'MacOS', path.basename(appBundle, '.app'))
        : appBundle
    if (!fs.existsSync(executable)) {
      throw new Error(`APP_EXECUTABLE_NOT_FOUND:${executable}`)
    }
    await new Promise((resolve, reject) => {
      const child = spawn(executable, ['--tuff-orchestration-smoke'], {
        env: {
          ...process.env,
          TUFF_PACKAGED_ACCEPTANCE_ISOLATED: '1',
          TUFF_STARTUP_BENCHMARK_USER_DATA_DIR: profile.userDataDir,
          TUFF_ORCHESTRATION_SMOKE_OUT: profile.evidencePath
        },
        stdio: 'ignore'
      })
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new Error(`ORCHESTRATION_SMOKE_TIMEOUT:${timeoutMs}`))
      }, timeoutMs)
      child.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(`ORCHESTRATION_SMOKE_EXIT_${code}`))
      })
    })
    if (!fs.existsSync(profile.evidencePath)) {
      throw new Error('ORCHESTRATION_SMOKE_EVIDENCE_MISSING')
    }
    return JSON.parse(fs.readFileSync(profile.evidencePath, 'utf8'))
  } finally {
    profile.cleanup()
  }
}

function parseCliArgs(argv) {
  const args = {
    evidenceFile: null,
    appBundle: null,
    out: null,
    timeoutMs: 120_000
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--evidence' && argv[i + 1]) args.evidenceFile = argv[++i]
    else if (token === '--appBundle' && argv[i + 1]) args.appBundle = argv[++i]
    else if (token === '--out' && argv[i + 1]) args.out = argv[++i]
    else if (token === '--timeoutMs' && argv[i + 1]) args.timeoutMs = Number(argv[++i])
  }
  return args
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  let raw
  if (args.evidenceFile) {
    raw = JSON.parse(fs.readFileSync(args.evidenceFile, 'utf8'))
  } else if (args.appBundle) {
    raw = await runPackagedOrchestrationBinary(args.appBundle, args.timeoutMs)
  } else {
    throw new Error('USAGE: provide --evidence <json> or --appBundle <path>')
  }
  const report = buildPackagedOrchestrationSmokeReport(raw)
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
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
