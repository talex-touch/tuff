import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  COREAPP_VISIBLE_EXPERIENCE_EVIDENCE_SCHEMA,
  COREAPP_VISIBLE_EXPERIENCE_SURFACES,
  buildCoreAppVisibleExperienceManifest
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'
import {
  RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS,
  evaluateVisibleExperienceManifest,
  parseArgs
} from './coreapp-visible-experience-verify'

const repoRoot = path.resolve(__dirname, '../../..')
const scriptPath = path.join(__dirname, 'coreapp-visible-experience-verify.ts')

interface RunVerifierOptions {
  requireCurrentVersion?: boolean
  rejectRetiredSurfaces?: boolean
  requireEvidenceTags?: boolean
  requireExistingArtifacts?: boolean
  requireNonEmptyArtifacts?: boolean
}

interface VerifierFailure {
  status?: number
  output: string
}

function runVerifier(manifestPath: string, options: RunVerifierOptions = {}): string {
  return execFileSync(
    'corepack',
    [
      'pnpm',
      'exec',
      'tsx',
      scriptPath,
      '--input',
      manifestPath,
      ...(options.requireEvidenceTags !== false ? ['--requireEvidenceTags'] : []),
      ...(options.requireExistingArtifacts !== false ? ['--requireExistingArtifacts'] : []),
      ...(options.requireNonEmptyArtifacts ? ['--requireNonEmptyArtifacts'] : []),
      ...(options.requireCurrentVersion ? ['--requireCurrentVersion'] : []),
      ...(options.rejectRetiredSurfaces ? ['--rejectRetiredSurfaces'] : []),
      '--compact'
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
}

function captureVerifierFailure(manifestPath: string, options?: RunVerifierOptions): string {
  try {
    runVerifier(manifestPath, options)
    return ''
  } catch (error) {
    return formatVerifierFailure(error).output
  }
}

function captureVerifierFailureDetails(
  manifestPath: string,
  options?: RunVerifierOptions
): VerifierFailure | null {
  try {
    runVerifier(manifestPath, options)
    return null
  } catch (error) {
    return formatVerifierFailure(error)
  }
}

function formatVerifierFailure(error: unknown): VerifierFailure {
  const message = error instanceof Error ? error.message : String(error)
  if (!error || typeof error !== 'object') return { output: message }

  const stdout =
    'stdout' in error && (typeof error.stdout === 'string' || Buffer.isBuffer(error.stdout))
      ? error.stdout.toString()
      : undefined
  const stderr =
    'stderr' in error && (typeof error.stderr === 'string' || Buffer.isBuffer(error.stderr))
      ? error.stderr.toString()
      : undefined

  return {
    status: 'status' in error && typeof error.status === 'number' ? error.status : undefined,
    output: [message, stdout, stderr].filter(Boolean).join('\n')
  }
}

function currentCoreAppVersion(): string {
  const packageJson: unknown = JSON.parse(
    readFileSync(path.join(repoRoot, 'apps/core-app/package.json'), 'utf8')
  )
  if (
    !packageJson ||
    typeof packageJson !== 'object' ||
    !('version' in packageJson) ||
    typeof packageJson.version !== 'string'
  ) {
    throw new Error('CoreApp package version is unavailable')
  }

  return packageJson.version
}

function writeManifest(dir: string, baselineVersion: string): string {
  const manifestPath = path.join(dir, 'manifest.json')
  writeFileSync(
    manifestPath,
    JSON.stringify(
      buildCoreAppVisibleExperienceManifest({
        baselineVersion,
        generatedAt: '2026-07-13T00:00:00.000Z',
        evidenceDir: '.'
      }),
      null,
      2
    )
  )
  return manifestPath
}

describe('coreapp visible experience verifier cli', () => {
  it('checks files referenced only by evidenceTagArtifacts', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-verify-'))
    const attachedArtifact = 'attached.png'
    writeFileSync(path.join(dir, attachedArtifact), 'png')

    const manifest = buildCoreAppVisibleExperienceManifest({
      baselineVersion: '2.4.12-beta.8',
      generatedAt: '2026-06-20T00:00:00.000Z',
      evidenceDir: '.'
    })
    const coreboxAiAsk = manifest.surfaces.find((item) => item.id === 'corebox-ai-ask')
    expect(coreboxAiAsk).toBeDefined()
    if (!coreboxAiAsk) return

    coreboxAiAsk.artifactPaths = [attachedArtifact]
    coreboxAiAsk.evidenceTags = ['AI-STABLE-06']
    coreboxAiAsk.evidenceTagArtifacts = {
      'AI-STABLE-06': ['tag-only-missing.png']
    }

    const manifestPath = path.join(dir, 'manifest.json')
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          ...manifest,
          schema: COREAPP_VISIBLE_EXPERIENCE_EVIDENCE_SCHEMA
        },
        null,
        2
      )
    )

    expect(captureVerifierFailure(manifestPath)).toMatch(/tag-only-missing\.png/)
  })

  it('accepts a manifest whose baseline matches the current package version when required', () => {
    const currentVersion = currentCoreAppVersion()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-verify-'))
    const manifestPath = writeManifest(dir, currentVersion)

    expect(
      JSON.parse(
        runVerifier(manifestPath, {
          requireCurrentVersion: true,
          requireEvidenceTags: false,
          requireExistingArtifacts: false
        })
      )
    ).toMatchObject({
      baselineVersion: currentVersion,
      gate: { passed: true, failures: [] }
    })
  })

  it('fails the current-version gate for a stale manifest and reports both versions', () => {
    const currentVersion = currentCoreAppVersion()
    const staleVersion = `${currentVersion}-stale-baseline`
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-verify-'))
    const manifestPath = writeManifest(dir, staleVersion)

    const failure = captureVerifierFailureDetails(manifestPath, {
      requireCurrentVersion: true,
      requireEvidenceTags: false,
      requireExistingArtifacts: false
    })

    expect(failure?.status).toBe(1)
    expect(failure?.output).toContain(
      `Visible experience baseline version mismatch: manifest=${staleVersion}, current=${currentVersion}`
    )
  })

  it('continues to verify historical baselines when the current-version flag is absent', () => {
    const staleVersion = `${currentCoreAppVersion()}-historical-baseline`
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-verify-'))
    const manifestPath = writeManifest(dir, staleVersion)

    expect(
      JSON.parse(
        runVerifier(manifestPath, {
          requireEvidenceTags: false,
          requireExistingArtifacts: false
        })
      )
    ).toMatchObject({
      baselineVersion: staleVersion,
      gate: { passed: true, failures: [] }
    })
  })

  it('allows retired Assistant surfaces on historical baselines and skips their pruned artifacts', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-verify-retired-'))
    const manifest = buildCoreAppVisibleExperienceManifest({
      baselineVersion: '2.4.12-beta.8',
      generatedAt: '2026-06-24T00:00:00.000Z',
      evidenceDir: '.'
    })
    for (const surface of manifest.surfaces) {
      const fileName = `${surface.id}.png`
      writeFileSync(path.join(dir, fileName), 'non-empty')
      surface.artifactPaths = [fileName]
    }
    for (const retiredId of RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS) {
      manifest.surfaces.push({
        id: retiredId,
        status: 'passed',
        artifactPaths: [`${retiredId}-pruned.png`],
        checkedEvidence: [],
        evidenceTags: [],
        evidenceTagArtifacts: {}
      })
    }

    const manifestPath = path.join(dir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

    const historicalEval = await evaluateVisibleExperienceManifest(manifest, {
      input: manifestPath,
      requireExistingArtifacts: true,
      requireNonEmptyArtifacts: true,
      pretty: false
    })

    expect(historicalEval.activeSurfaceCount).toBe(COREAPP_VISIBLE_EXPERIENCE_SURFACES.length)
    expect(historicalEval.activeSurfaceCount).toBe(11)
    expect(historicalEval.retiredSurfaceIds).toEqual([...RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS])
    expect(historicalEval.gate).toEqual({ passed: true, failures: [] })
  })

  it('rejects retired Assistant surfaces under --requireCurrentVersion and --rejectRetiredSurfaces', async () => {
    const currentVersion = currentCoreAppVersion()
    const manifest = buildCoreAppVisibleExperienceManifest({
      baselineVersion: currentVersion,
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceDir: '.'
    })
    manifest.surfaces.push({
      id: 'assistant-floating-ball-entry',
      status: 'passed',
      artifactPaths: ['assistant.png'],
      checkedEvidence: [],
      evidenceTags: [],
      evidenceTagArtifacts: {}
    })

    const currentVersionEval = await evaluateVisibleExperienceManifest(
      manifest,
      {
        requireCurrentVersion: true,
        pretty: false
      },
      currentVersion
    )
    expect(currentVersionEval.gate.passed).toBe(false)
    expect(currentVersionEval.gate.failures).toContain(
      'Retired visible experience surface item must be removed from current-version manifest: assistant-floating-ball-entry'
    )

    const explicitRejectEval = await evaluateVisibleExperienceManifest(manifest, {
      rejectRetiredSurfaces: true,
      pretty: false
    })
    expect(explicitRejectEval.gate.passed).toBe(false)
    expect(explicitRejectEval.gate.failures).toContain(
      'Retired visible experience surface item must be removed from current-version manifest: assistant-floating-ball-entry'
    )
  })

  it('rejects duplicate and unknown surface IDs instead of silently ignoring them', async () => {
    const manifest = buildCoreAppVisibleExperienceManifest({
      baselineVersion: '2.4.17-beta.2',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceDir: '.'
    })
    manifest.surfaces.push(
      { ...manifest.surfaces[0]! },
      {
        id: 'nonexistent-surface-typo',
        status: 'passed',
        artifactPaths: [],
        checkedEvidence: [],
        evidenceTags: [],
        evidenceTagArtifacts: {}
      }
    )

    const result = await evaluateVisibleExperienceManifest(manifest, { pretty: false })
    expect(result.gate.passed).toBe(false)
    expect(result.duplicateSurfaceIds).toEqual([manifest.surfaces[0]!.id])
    expect(result.unknownSurfaceIds).toEqual(['nonexistent-surface-typo'])
    expect(result.gate.failures).toEqual(
      expect.arrayContaining([
        `Duplicate visible experience surface item: ${manifest.surfaces[0]!.id}`,
        'Unknown visible experience surface item: nonexistent-surface-typo'
      ])
    )
  })

  it('rejects zero-byte artifacts under --requireNonEmptyArtifacts and validates missing --input values', async () => {
    expect(() => parseArgs(['--input'])).toThrow('Missing value for --input')

    const dir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-verify-empty-'))
    const manifest = buildCoreAppVisibleExperienceManifest({
      baselineVersion: '2.4.17-beta.2',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceDir: '.'
    })
    for (const surface of manifest.surfaces) {
      const fileName = `${surface.id}.png`
      writeFileSync(path.join(dir, fileName), surface.id === 'startup-first-screen' ? '' : 'bytes')
      surface.artifactPaths = [fileName]
    }
    const manifestPath = path.join(dir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

    const result = await evaluateVisibleExperienceManifest(manifest, {
      input: manifestPath,
      requireNonEmptyArtifacts: true,
      requireExistingArtifacts: true,
      requireArtifactPaths: true,
      pretty: false
    })
    expect(result.gate.passed).toBe(false)
    expect(result.gate.failures).toContain(
      'Visible experience artifact is empty or not a file: startup-first-screen.png'
    )
  })
})
