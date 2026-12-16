import { describe, expect, it } from 'vitest'
import {
  LINUX_ACCEPTANCE_EVIDENCE_SCHEMA,
  parseLinuxAcceptanceArgs,
  runLinuxContractSelfCheck,
  verifyLinuxAcceptanceEvidence,
  type LinuxAcceptanceEvidence
} from './linux-acceptance-verify'

function createValidRuntimeEvidence(
  overrides: Partial<LinuxAcceptanceEvidence> = {}
): LinuxAcceptanceEvidence {
  return {
    schema: LINUX_ACCEPTANCE_EVIDENCE_SCHEMA,
    generatedAt: '2026-12-15T00:00:00.000Z',
    platform: 'linux',
    arch: 'x64',
    mode: 'runtime',
    checks: {
      sandboxAppArmor: {
        kernelRestrictUnprivilegedUserns: true,
        appArmorProfileBundled: true,
        appImageLaunchVerdict: 'ok',
        debLaunchVerdict: 'ok',
        withoutNoSandboxFlag: true
      },
      desktopAppScan: {
        scannedCount: 42,
        xdgRootsCovered: true,
        hiddenAndNoDisplayFiltered: true,
        desktopEnvironmentFiltered: true,
        tryExecValidated: true,
        localeFallbackVerified: true,
        keywordsAndGenericNameExtracted: true
      },
      iconIndex: {
        indexedIconCount: 180,
        preIndexedWithoutStatStorm: true,
        supportedFormats: ['.png', '.svg', '.xpm'],
        themeFallbackVerified: true
      },
      ocrContract: {
        platform: 'linux',
        engine: 'tesseract',
        supported: true,
        availableLanguages: ['chi_sim', 'eng', 'osd'],
        sampleRecognitionPassed: true,
        tsvBlocksVerified: true
      },
      fileSearchBackend: {
        status: 'supported',
        activeBackend: 'plocate',
        availableBackends: ['plocate', 'fd'],
        reasonCode: 'LINUX_FILE_SEARCH_READY',
        dashQuerySafe: true,
        directoryFilterApplied: true
      },
      updateHandoff: {
        appImageAtomicReplaceVerified: true,
        appImageBackupRollbackVerified: true,
        appImageExecutablePermissionVerified: true,
        debHandoffVerified: true,
        rpmHandoffVerified: true,
        unsupportedFormatRejected: true
      }
    },
    ...overrides
  }
}

describe('linux-acceptance-verify', () => {
  it('passes strict full Linux runtime acceptance evidence', () => {
    const result = verifyLinuxAcceptanceEvidence(createValidRuntimeEvidence(), {
      strict: true,
      requireBothPackages: true,
      requireOcrAvailable: true,
      requireOcrRecognition: true,
      requireIndexedFileSearch: true
    })

    expect(result.gate.passed).toBe(true)
    expect(result.gate.failures).toEqual([])
    expect(result.gate.checksPassed).toBe(result.gate.checksTotal)
  })

  it('accepts honest degraded OCR and file search contracts when optional, and rejects them when missing recovery hints', () => {
    const degraded = createValidRuntimeEvidence()
    degraded.checks.ocrContract = {
      platform: 'linux',
      engine: 'tesseract',
      supported: false,
      reasonCode: 'LINUX_OCR_TESSERACT_MISSING',
      recovery: 'sudo apt install tesseract-ocr tesseract-ocr-chi-sim'
    }
    degraded.checks.fileSearchBackend = {
      status: 'degraded',
      activeBackend: 'fdfind',
      availableBackends: ['fdfind'],
      reasonCode: 'LINUX_FILE_SEARCH_UNINDEXED_FALLBACK',
      recovery: 'sudo apt install plocate && sudo updatedb',
      dashQuerySafe: true,
      directoryFilterApplied: true
    }

    const relaxed = verifyLinuxAcceptanceEvidence(degraded, { strict: true })
    expect(relaxed.gate.passed).toBe(true)
    expect(relaxed.gate.warnings).toHaveLength(2)

    const strictIndexed = verifyLinuxAcceptanceEvidence(degraded, {
      strict: true,
      requireOcrAvailable: true,
      requireIndexedFileSearch: true
    })
    expect(strictIndexed.gate.passed).toBe(false)
    expect(strictIndexed.gate.failures.some((msg) => msg.includes('OCR is required'))).toBe(true)
    expect(
      strictIndexed.gate.failures.some((msg) =>
        msg.includes('Indexed Linux file search is required')
      )
    ).toBe(true)

    // Missing recovery hint fails closed even without strict OCR/search requirement flags.
    degraded.checks.ocrContract.recovery = ''
    degraded.checks.fileSearchBackend.recovery = ''
    const silentDegraded = verifyLinuxAcceptanceEvidence(degraded)
    expect(silentDegraded.gate.passed).toBe(false)
    expect(
      silentDegraded.gate.failures.some((msg) =>
        msg.includes('actionable recovery hint naming tesseract')
      )
    ).toBe(true)
    expect(
      silentDegraded.gate.failures.some((msg) =>
        msg.includes('fileSearchBackend.status="degraded" requires an actionable recovery hint')
      )
    ).toBe(true)
  })

  it('rejects sandbox/AppArmor regressions, missing icon formats, and incomplete update handoffs', () => {
    const broken = createValidRuntimeEvidence()
    broken.checks.sandboxAppArmor.withoutNoSandboxFlag = false
    broken.checks.sandboxAppArmor.debLaunchVerdict = 'failed'
    broken.checks.iconIndex.supportedFormats = ['.png', '.svg']
    broken.checks.updateHandoff.rpmHandoffVerified = false
    broken.checks.desktopAppScan.hiddenAndNoDisplayFiltered = false

    const result = verifyLinuxAcceptanceEvidence(broken, { strict: true })
    expect(result.gate.passed).toBe(false)
    expect(result.gate.failures).toEqual(
      expect.arrayContaining([
        expect.stringContaining('withoutNoSandboxFlag'),
        expect.stringContaining('Linux package launch failed'),
        expect.stringContaining('.xpm'),
        expect.stringContaining('rpmHandoffVerified'),
        expect.stringContaining('hiddenAndNoDisplayFiltered')
      ])
    )
  })

  it('rejects self-check or non-Linux evidence under --strict mode', () => {
    const nonLinux = createValidRuntimeEvidence({ platform: 'darwin', mode: 'self-check' })
    const result = verifyLinuxAcceptanceEvidence(nonLinux, { strict: true })
    expect(result.gate.passed).toBe(false)
    expect(result.gate.failures.some((msg) => msg.includes('platform=darwin'))).toBe(true)
    expect(result.gate.failures.some((msg) => msg.includes('mode=self-check'))).toBe(true)
  })

  it('runs the live in-process Linux contract self-check end-to-end and passes verification', async () => {
    const evidence = await runLinuxContractSelfCheck()
    const verified = verifyLinuxAcceptanceEvidence(evidence, {
      requireOcrAvailable: true,
      requireOcrRecognition: true,
      requireIndexedFileSearch: true
    })

    expect(verified.gate.passed).toBe(true)
    expect(verified.gate.failures).toEqual([])
    expect(evidence.checks.sandboxAppArmor.appArmorProfileBundled).toBe(true)
    expect(evidence.checks.desktopAppScan.scannedCount).toBe(1)
    expect(evidence.checks.iconIndex.supportedFormats).toEqual(['.png', '.svg', '.xpm'])
    expect(evidence.checks.updateHandoff.rpmHandoffVerified).toBe(true)
  })

  it('parses CLI flags cleanly', () => {
    expect(
      parseLinuxAcceptanceArgs([
        '--self-check',
        '--requireOcrRecognition',
        '--requireIndexedFileSearch',
        '--compact'
      ])
    ).toEqual({
      pretty: false,
      selfCheck: true,
      requireOcrRecognition: true,
      requireOcrAvailable: true,
      requireIndexedFileSearch: true,
      requireFileSearchAvailable: true
    })
    expect(() => parseLinuxAcceptanceArgs(['--unknown-flag'])).toThrow('Unknown argument')
  })
})
