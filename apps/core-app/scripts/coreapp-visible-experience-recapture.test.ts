import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COREAPP_VISIBLE_EXPERIENCE_SURFACES,
  buildCoreAppVisibleExperienceManifest
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'
import { buildReadinessReport, readAppBundleVersion } from './coreapp-visible-experience-readiness'
import {
  SURFACE_RECAPTURE_COMMANDS,
  buildRollingBetaRecaptureReport,
  initializeRollingBetaRecaptureWorkspace,
  parseArgs,
  renderRollingBetaRecaptureRunbook
} from './coreapp-visible-experience-recapture'
import {
  buildRollingBetaRecommendedCommand,
  buildRollingBetaVisibleExperienceTemplate
} from './coreapp-visible-experience-template'
import {
  RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS,
  readCurrentCoreAppVersion
} from './coreapp-visible-experience-verify'

const repoRoot = path.resolve(__dirname, '../../..')

function createMockAppBundle(rootDir: string, version: string): string {
  const bundleDir = path.join(rootDir, 'tuff.app')
  const contentsDir = path.join(bundleDir, 'Contents')
  mkdirSync(contentsDir, { recursive: true })
  writeFileSync(
    path.join(contentsDir, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
</dict>
</plist>
`
  )
  return bundleDir
}

function createPassingCurrentVersionManifest(dir: string, version: string): string {
  const manifest = buildCoreAppVisibleExperienceManifest({
    baselineVersion: version,
    generatedAt: '2026-12-15T00:00:00.000Z',
    evidenceDir: '.'
  })

  manifest.surfaces = manifest.surfaces.map((item) => {
    const surface = COREAPP_VISIBLE_EXPERIENCE_SURFACES.find((entry) => entry.id === item.id)!
    const primaryName = surface.requiresVisualArtifact ? `${surface.id}.png` : `${surface.id}.md`
    writeFileSync(path.join(dir, primaryName), `evidence:${surface.id}`)

    const tagArtifacts: Record<string, string[]> = {}
    for (const tag of surface.requiredEvidenceTags ?? []) {
      const tagFile = `${surface.id}-${tag.toLowerCase()}.png`
      writeFileSync(path.join(dir, tagFile), `tag:${tag}`)
      tagArtifacts[tag] = [tagFile]
    }

    return {
      ...item,
      status: 'passed',
      artifactPaths: [primaryName, ...Object.values(tagArtifacts).flat()],
      checkedEvidence: [...surface.requiredEvidence],
      evidenceTags: [...(surface.requiredEvidenceTags ?? [])],
      evidenceTagArtifacts: tagArtifacts
    }
  })

  const manifestPath = path.join(dir, 'coreapp-visible-experience-manifest.json')
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return manifestPath
}

describe('coreapp visible experience rolling-beta recapture tooling', () => {
  it('maps every active surface to a recapture command and excludes retired Assistant surfaces', () => {
    const activeIds = COREAPP_VISIBLE_EXPERIENCE_SURFACES.map((surface) => surface.id)
    expect(activeIds).toHaveLength(11)
    expect(Object.keys(SURFACE_RECAPTURE_COMMANDS).sort()).toEqual([...activeIds].sort())
    for (const retiredId of RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS) {
      expect(activeIds).not.toContain(retiredId)
      expect(SURFACE_RECAPTURE_COMMANDS[retiredId]).toBeUndefined()
    }
    for (const selfLaunchingProbeId of ['app-index-workbench', 'workflow-use-model-review-queue']) {
      const command = SURFACE_RECAPTURE_COMMANDS[selfLaunchingProbeId]?.command ?? ''
      expect(command).not.toContain('--remoteDebuggingUrl')
      expect(command).toContain('--appBundle')
      expect(command).toContain('--port')
      expect(command).toContain('--outputDir')
      expect(command).toContain('--dateStamp')
    }
  })

  it('parses CLI arguments and rejects invalid modes or missing values', () => {
    expect(parseArgs(['--mode', 'plan', '--markdown', '--compact'])).toEqual({
      mode: 'plan',
      force: false,
      markdown: true,
      pretty: false
    })
    expect(() => parseArgs(['--mode', 'invalid'])).toThrow('Invalid --mode value')
    expect(() => parseArgs(['--manifest'])).toThrow('Missing value for --manifest')
    expect(() => parseArgs(['--initDir'])).toThrow('Missing value for --initDir')
    expect(() => parseArgs(['--appBundle'])).toThrow('Missing value for --appBundle')
  })

  it('audits the historical 2026-06-18 manifest as stale and flags the 2 retired Assistant surfaces', async () => {
    const currentVersion = await readCurrentCoreAppVersion()
    const historicalManifestPath = path.join(
      repoRoot,
      'docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json'
    )

    const report = await buildRollingBetaRecaptureReport({
      manifestPath: historicalManifestPath
    })

    expect(report.currentVersion).toBe(currentVersion)
    expect(report.manifestBaselineVersion).toBe('2.4.12-beta.8')
    expect(report.baselineAligned).toBe(false)
    expect(report.activeSurfaceCount).toBe(11)
    expect(report.surfacesNeedingRecapture).toBe(11)
    expect(report.retiredSurfaceIdsInManifest).toEqual([...RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS])
    expect(report.gate.passed).toBe(false)
    expect(report.gate.failures).toEqual(
      expect.arrayContaining([
        `Visible experience baseline version mismatch: manifest=2.4.12-beta.8, current=${currentVersion}`,
        'Retired visible experience surface item must be removed from current-version manifest: assistant-floating-ball-entry',
        'Retired visible experience surface item must be removed from current-version manifest: assistant-screenshot-translate'
      ])
    )
    expect(report.strictVerifyCommand).toContain('--requireCurrentVersion')
  })

  it('scaffolds a clean 11-surface rolling-beta recapture workspace without pre-claiming pass', async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-recapture-init-'))
    const workspaceDir = path.join(tempDir, 'recapture-run')
    const currentVersion = await readCurrentCoreAppVersion()
    const bundleDir = createMockAppBundle(tempDir, currentVersion)

    const initialized = await initializeRollingBetaRecaptureWorkspace({
      initDir: workspaceDir,
      appBundlePath: bundleDir,
      generatedAt: '2026-12-15T00:00:00.000Z'
    })

    expect(initialized.report.baselineAligned).toBe(true)
    expect(initialized.report.activeSurfaceCount).toBe(11)
    expect(initialized.report.retiredSurfaceIdsInManifest).toEqual([])
    expect(initialized.report.packagedBundle.matchesCurrentVersion).toBe(true)
    expect(initialized.report.gate.passed).toBe(false)
    expect(initialized.report.surfacesNeedingRecapture).toBe(11)

    const manifestJson = JSON.parse(readFileSync(initialized.manifestPath, 'utf8')) as {
      baselineVersion: string
      surfaces: Array<{ id: string; status: string }>
      verification?: { recommendedCommand?: string }
    }
    expect(manifestJson.baselineVersion).toBe(currentVersion)
    expect(manifestJson.surfaces).toHaveLength(11)
    expect(manifestJson.surfaces.every((s) => s.status === 'pending')).toBe(true)
    expect(manifestJson.verification?.recommendedCommand).toContain('--requireCurrentVersion')

    const checklist = readFileSync(initialized.checklistPath, 'utf8')
    expect(checklist).toContain(`- Baseline version: ${currentVersion}`)

    const runbook = readFileSync(initialized.runbookPath, 'utf8')
    expect(runbook).toContain(`Recapture Runbook (${currentVersion})`)
    expect(runbook).toContain('--requireCurrentVersion')
    expect(runbook).toContain('assistant-floating-ball-entry')

    await expect(
      initializeRollingBetaRecaptureWorkspace({ initDir: workspaceDir })
    ).rejects.toThrow('Refusing to overwrite existing visible experience manifest')
  })

  it('passes strict current-version check when all 11 active surfaces have real current-version artifacts', async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-recapture-pass-'))
    const currentVersion = await readCurrentCoreAppVersion()
    const manifestPath = createPassingCurrentVersionManifest(tempDir, currentVersion)
    const bundleDir = createMockAppBundle(tempDir, currentVersion)

    const report = await buildRollingBetaRecaptureReport({
      manifestPath,
      appBundlePath: bundleDir
    })

    expect(report.baselineAligned).toBe(true)
    expect(report.activeSurfaceCount).toBe(11)
    expect(report.passedActiveSurfaceCount).toBe(11)
    expect(report.surfacesNeedingRecapture).toBe(0)
    expect(report.retiredSurfaceIdsInManifest).toEqual([])
    expect(report.packagedBundle.matchesCurrentVersion).toBe(true)
    expect(report.gate).toEqual({ passed: true, failures: [] })

    const markdown = renderRollingBetaRecaptureRunbook(report)
    expect(markdown).toContain('**PASSED**')
  })

  it('fails recapture gate when packaged app bundle is missing or version-mismatched', async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-recapture-bundle-gate-'))
    const currentVersion = await readCurrentCoreAppVersion()
    const manifestPath = createPassingCurrentVersionManifest(tempDir, currentVersion)

    const missingBundlePath = path.join(tempDir, 'missing.app')
    const missingReport = await buildRollingBetaRecaptureReport({
      manifestPath,
      appBundlePath: missingBundlePath
    })
    expect(missingReport.packagedBundle.exists).toBe(false)
    expect(missingReport.packagedBundle.matchesCurrentVersion).toBe(false)
    expect(missingReport.gate.passed).toBe(false)
    expect(missingReport.gate.failures).toEqual([
      `Packaged app bundle missing: ${path.resolve(missingBundlePath)}`
    ])

    const staleBundlePath = createMockAppBundle(tempDir, '2.4.12-beta.8')
    const staleReport = await buildRollingBetaRecaptureReport({
      manifestPath,
      appBundlePath: staleBundlePath
    })
    expect(staleReport.packagedBundle.exists).toBe(true)
    expect(staleReport.packagedBundle.matchesCurrentVersion).toBe(false)
    expect(staleReport.gate.passed).toBe(false)
    expect(staleReport.gate.failures).toEqual([
      `Packaged app bundle version mismatch: bundle=2.4.12-beta.8, current=${currentVersion} (${path.resolve(staleBundlePath)})`
    ])
  })

  it('detects stale packaged app bundle Info.plist versions during recapture & readiness checks', async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-readiness-'))
    const currentVersion = await readCurrentCoreAppVersion()
    const staleBundle = createMockAppBundle(tempDir, '2.4.12-beta.8')
    const matchingBundle = createMockAppBundle(path.join(tempDir, 'fresh'), currentVersion)

    expect(await readAppBundleVersion(staleBundle)).toBe('2.4.12-beta.8')
    expect(await readAppBundleVersion(matchingBundle)).toBe(currentVersion)

    const readyReport = await buildReadinessReport(
      {
        appBundle: matchingBundle,
        remoteDebuggingUrl: 'http://127.0.0.1:9342/json/list',
        screenRecording: 'granted',
        pretty: false
      },
      {
        expectedVersion: currentVersion,
        probeRemoteDebugging: async () => true
      }
    )
    expect(readyReport.ready).toBe(true)
    expect(readyReport.checks.find((c) => c.id === 'packaged-artifact')?.status).toBe('ready')
    expect(readyReport.checks.find((c) => c.id === 'electron-dev-capture')?.status).toBe('ready')

    const staleReport = await buildReadinessReport(
      {
        appBundle: staleBundle,
        remoteDebuggingUrl: 'http://127.0.0.1:9342/json/list',
        screenRecording: 'granted',
        pretty: false
      },
      {
        expectedVersion: currentVersion,
        probeRemoteDebugging: async () => true
      }
    )
    expect(staleReport.ready).toBe(false)
    expect(staleReport.checks.find((c) => c.id === 'packaged-artifact')?.status).toBe('blocked')
  })

  it('aligns template --output checklist placement and includes --requireCurrentVersion', () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'coreapp-visible-template-'))
    const outputFile = path.join(tempDir, 'custom-manifest.json')
    const template = buildRollingBetaVisibleExperienceTemplate({
      baselineVersion: '2.4.17-beta.2',
      output: outputFile,
      generatedAt: '2026-12-15T00:00:00.000Z'
    })

    expect(template.checklistOutputPath).toBe(
      path.join(tempDir, 'COREAPP_VISIBLE_EXPERIENCE_CHECKLIST.md')
    )
    expect(template.manifest.verification?.recommendedCommand).toBe(
      buildRollingBetaRecommendedCommand(outputFile)
    )
    expect(template.manifest.verification?.recommendedCommand).toContain('--requireCurrentVersion')
  })
})
