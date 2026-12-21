import { describe, expect, it } from 'vitest'
import { evaluateOrchestrationGaReadiness } from './orchestration-ga-gate.mjs'
import {
  buildPackagedOrchestrationSmokeReport,
  checkSharedMachineOrchestrationSafety,
  createIsolatedSmokeProfile,
  E01_TO_E25_IDS,
  evaluateOrchestrationSmokeSteps,
  validateE01ToE25Matrix
} from './packaged-orchestration-smoke.mjs'

function makePassingSmokeInput(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'darwin',
    arch: 'arm64',
    version: '2.4.18',
    buildSha: '91cb33caf1234',
    signed: true,
    operator: 'qa-release-bot',
    steps: {
      step1Settings: {
        flagPersisted: true,
        defaultLeadExecutor: 'default-pi',
        maxConcurrentChildren: 4,
        maxAutoTurnsWithoutHuman: 12
      },
      step2WarmPools: {
        executors: {
          pi: { multiTurnPassed: true, unexpectedRespawns: 0 },
          claude: { multiTurnPassed: true, unexpectedRespawns: 0 },
          codex: { multiTurnPassed: true, unexpectedRespawns: 0 },
          omp: { multiTurnPassed: true, unexpectedRespawns: 0 }
        }
      },
      step3Delegation: {
        subtaskCount: 2,
        isolatedWorktreesVerified: true,
        sidebarTreeRendered: true,
        liveDelegationCardUpdated: true,
        worktreeDiffDrawerRendered: true,
        parentSynthesisStreamed: true
      },
      step4InteractiveAndRecovery: {
        workerAskPausedAndResumed: true,
        toolGatewayConfirmationResolved: true,
        herdrTakeoverHandedOff: true,
        reconcileOnStartupPassed: true,
        stuckTasksAfterRestart: 0,
        duplicateDispatches: 0,
        sqliteBusyCount: 0,
        orphanProcessCount: 0
      },
      step5CloudSyncIsolation: {
        leakedInternalMessages: 0,
        leakedWorkerSessions: 0,
        leakedHandoffMetadata: 0
      }
    },
    matrixCells: E01_TO_E25_IDS.map((id) => ({ id, status: 'pass', note: 'verified' })),
    ...overrides
  }
}

describe('packaged orchestration E01-E25 smoke runner & GA gate (L115)', () => {
  it('enforces shared-machine safety guard (port 5173 and default profile) and creates clean isolated temp profile', async () => {
    const blocked = await checkSharedMachineOrchestrationSafety({
      checkPortListening: async () => true,
      processListText:
        'Electron Helper --user-data-dir=/Users/dev/Library/Application Support/@talex-touch/core-app'
    })
    expect(blocked.safeToLaunchElectron).toBe(false)
    expect(blocked.reasons).toEqual([
      'VITE_DEV_PORT_5173_ACTIVE',
      'DEFAULT_CORE_APP_PROFILE_ACTIVE'
    ])

    const profile = createIsolatedSmokeProfile()
    expect(profile.userDataDir).toContain('tuff-orchestration-smoke-')
    profile.cleanup()
  })

  it('validates all 5 smoke steps and full 25-cell E01-E25 matrix', () => {
    const report = buildPackagedOrchestrationSmokeReport(makePassingSmokeInput())
    expect(report.passed).toBe(true)
    expect(report.steps.passed).toBe(true)
    expect(report.matrix.passed).toBe(true)
    expect(report.matrix.passedCount).toBe(25)

    // Detect codex respawn, SQLITE_BUSY, and cloud sync leakage
    const brokenSteps = evaluateOrchestrationSmokeSteps({
      ...makePassingSmokeInput().steps,
      step2WarmPools: {
        executors: {
          pi: { multiTurnPassed: true, unexpectedRespawns: 0 },
          claude: { multiTurnPassed: true, unexpectedRespawns: 0 },
          codex: { multiTurnPassed: true, unexpectedRespawns: 2 },
          omp: { multiTurnPassed: true, unexpectedRespawns: 0 }
        }
      },
      step4InteractiveAndRecovery: {
        ...makePassingSmokeInput().steps.step4InteractiveAndRecovery,
        sqliteBusyCount: 1
      },
      step5CloudSyncIsolation: {
        leakedInternalMessages: 1,
        leakedWorkerSessions: 0,
        leakedHandoffMetadata: 0
      }
    })
    expect(brokenSteps.passed).toBe(false)
    expect(brokenSteps.failedSteps).toContain('step2WarmPools')
    expect(brokenSteps.failedSteps).toContain('step4InteractiveAndRecovery')
    expect(brokenSteps.failedSteps).toContain('step5CloudSyncIsolation')

    // Missing or pending matrix cells fail closed
    const incompleteMatrix = validateE01ToE25Matrix(
      E01_TO_E25_IDS.slice(0, 24).map((id) => ({ id, status: 'pass' }))
    )
    expect(incompleteMatrix.passed).toBe(false)
    expect(incompleteMatrix.missingIds).toEqual(['E25'])
  })

  it('requires passing signed macOS arm64 + Windows + Linux evidence for GA readiness and rejects darwin/x64 or unsigned builds', () => {
    const mac = buildPackagedOrchestrationSmokeReport(
      makePassingSmokeInput({ platform: 'darwin', arch: 'arm64', signed: true })
    )
    const win = buildPackagedOrchestrationSmokeReport(
      makePassingSmokeInput({ platform: 'win32', arch: 'x64', signed: true })
    )
    const linux = buildPackagedOrchestrationSmokeReport(
      makePassingSmokeInput({ platform: 'linux', arch: 'x64', signed: false })
    )

    const ready = evaluateOrchestrationGaReadiness([mac, win, linux])
    expect(ready.gaReady).toBe(true)
    expect(ready.recommendation).toBe('READY_FOR_GA_REVIEW')
    expect(ready.blockingReasons).toEqual([])

    // Missing Linux holds GA
    const partial = evaluateOrchestrationGaReadiness([mac, win])
    expect(partial.gaReady).toBe(false)
    expect(partial.recommendation).toBe('HOLD_BETA_FALSE')
    expect(partial.blockingReasons).toContain('MISSING_TARGET_EVIDENCE:linux')

    // Unsigned macOS build holds GA
    const unsignedMac = buildPackagedOrchestrationSmokeReport(
      makePassingSmokeInput({ platform: 'darwin', arch: 'arm64', signed: false })
    )
    const unsignedResult = evaluateOrchestrationGaReadiness([unsignedMac, win, linux])
    expect(unsignedResult.gaReady).toBe(false)
    expect(unsignedResult.blockingReasons).toContain('UNSIGNED_RELEASE_BUILD:macos-arm64')

    // Retired darwin/x64 submission is rejected
    const retiredMac = makePassingSmokeInput({ platform: 'darwin', arch: 'x64', signed: true })
    const retiredResult = evaluateOrchestrationGaReadiness([mac, win, linux, retiredMac])
    expect(retiredResult.gaReady).toBe(false)
    expect(retiredResult.blockingReasons).toContain('RETIRED_DARWIN_X64_SUBMISSION_NOT_SUPPORTED')
  })
})
