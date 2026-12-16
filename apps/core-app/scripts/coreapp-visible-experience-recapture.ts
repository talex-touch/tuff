#!/usr/bin/env tsx
import { realpathSync } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  COREAPP_VISIBLE_EXPERIENCE_SURFACES,
  type CoreAppVisibleExperienceGate,
  type CoreAppVisibleExperienceManifest,
  type CoreAppVisibleExperienceSurface
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'
import { readAppBundleVersion } from './coreapp-visible-experience-readiness'
import {
  buildRollingBetaRecommendedCommand,
  buildRollingBetaVisibleExperienceTemplate
} from './coreapp-visible-experience-template'
import {
  RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS,
  evaluateVisibleExperienceManifest,
  parseManifest,
  readCurrentCoreAppVersion
} from './coreapp-visible-experience-verify'

export type RecaptureMode = 'check' | 'plan'

export interface VisibleExperienceRecaptureCliOptions {
  mode: RecaptureMode
  manifest?: string
  initDir?: string
  appBundle?: string
  force: boolean
  markdown: boolean
  pretty: boolean
}

export interface SurfaceRecapturePlanItem {
  id: string
  group: CoreAppVisibleExperienceSurface['group']
  title: string
  requiresVisualArtifact: boolean
  currentStatus: string
  baselineAligned: boolean
  needsRecapture: boolean
  missingEvidenceCount: number
  missingEvidenceTags: string[]
  missingArtifacts: string[]
  probeCommand: string
  notes: string
}

export interface PackagedBundleAlignment {
  path: string
  exists: boolean
  bundleVersion: string | null
  matchesCurrentVersion: boolean
}

export interface RollingBetaRecaptureReport {
  schema: 'coreapp-visible-experience-recapture/v1'
  currentVersion: string
  manifestPath: string
  manifestBaselineVersion: string
  baselineAligned: boolean
  activeSurfaceCount: number
  passedActiveSurfaceCount: number
  surfacesNeedingRecapture: number
  retiredSurfaceIdsInManifest: string[]
  retiredSurfaceRegistry: readonly string[]
  unknownSurfaceIdsInManifest: string[]
  duplicateSurfaceIdsInManifest: string[]
  packagedBundle: PackagedBundleAlignment
  gate: CoreAppVisibleExperienceGate
  strictVerifyCommand: string
  surfaces: SurfaceRecapturePlanItem[]
}

const CORE_APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(CORE_APP_ROOT, '..', '..')
const DEFAULT_MANIFEST_PATH = path.join(
  REPO_ROOT,
  'docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json'
)
const DEFAULT_APP_BUNDLE_PATH = path.join(CORE_APP_ROOT, 'dist/mac-arm64/tuff.app')

export const SURFACE_RECAPTURE_COMMANDS: Readonly<
  Record<string, { command: string; notes: string }>
> = {
  'startup-packaged-hot': {
    command: 'corepack pnpm -C "apps/core-app" run startup:bench:packaged:hot',
    notes: 'Requires rebuilt packaged tuff.app matching current apps/core-app/package.json version.'
  },
  'startup-packaged-cold': {
    command: 'corepack pnpm -C "apps/core-app" run startup:bench:packaged:cold',
    notes: 'Uses isolated userData profiles; attach summary report + WAL/health long-tail notes.'
  },
  'startup-first-screen': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:readiness -- --remoteDebuggingUrl "http://127.0.0.1:<cdp-port>/json/list"',
    notes:
      'Capture first usable Settings screen and Settings/About Startup health summary over packaged CDP.'
  },
  'corebox-search-states': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:readiness -- --remoteDebuggingUrl "http://127.0.0.1:<cdp-port>/json/list"',
    notes:
      'Capture idle, searching/warm-up, no-result (retry + File Index settings), and mixed result pills over packaged CoreBox CDP.'
  },
  'app-index-workbench': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:app-index-workbench-probe -- --appBundle "dist/mac-arm64/tuff.app" --port <cdp-port> --outputDir "<evidence-dir>" --dateStamp "<YYYY-MM-DD>"',
    notes:
      'Captures App Index summary counts, source/diagnostic filters, and filtered-empty state (always pass --outputDir and --dateStamp to override historical defaults).'
  },
  'browser-login-recovery': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:login-recovery-probe -- --remoteDebuggingUrl "http://127.0.0.1:<cdp-port>/json/list"',
    notes:
      'Captures browser-open failure waiting session (manual URL + short-code copy) and timeout/network copy.'
  },
  'corebox-ai-ask': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:ai-ask-probe -- --remoteDebuggingUrl "http://127.0.0.1:<cdp-port>/json/list" --expectEvidenceTag AI-STABLE-01',
    notes:
      'Repeat with distinct screenshots for AI-STABLE-01 through AI-STABLE-08 plus copy-failure preview.'
  },
  'omnipanel-writing-tools': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:readiness -- --remoteDebuggingUrl "http://127.0.0.1:<cdp-port>/json/list"',
    notes:
      'Capture OmniPanel writing actions, AI preview metadata, replace confirmation, and selection recovery over packaged CDP.'
  },
  'workflow-use-model-review-queue': {
    command:
      'corepack pnpm -C "apps/core-app" run visible:experience:workflow-review-queue-probe -- --appBundle "dist/mac-arm64/tuff.app" --port <cdp-port> --outputDir "<evidence-dir>" --dateStamp "<YYYY-MM-DD>"',
    notes:
      'Captures Use Model output in Review Queue, status filters, cost/trace chips, and failed copy/replace retry (always pass --outputDir and --dateStamp to override historical defaults).'
  },
  'provider-registry-observability': {
    command: 'corepack pnpm -C "apps/core-app" run visible:experience:readiness',
    notes:
      'Capture Nexus Provider Registry Admin health, usage, scene run, failures, filters, and next-action hints (label seed data if non-prod).'
  },
  'provider-migration-evidence': {
    command: 'corepack pnpm -C "apps/core-app" run visible:experience:readiness',
    notes:
      'Attach Nexus Provider Registry migration dry-run or execute summary with secret redaction verified.'
  }
}

function printUsage(): void {
  console.log(`Usage:
  corepack pnpm -C "apps/core-app" exec tsx "scripts/coreapp-visible-experience-recapture.ts" -- [options]

Options:
  --mode <check|plan>   check (default): fail-closed exit 1 unless current-version gate passes.
                        plan: inspect manifest & print rolling-beta recapture plan (exit 0).
  --manifest <path>     Manifest JSON to inspect. Defaults to the historical AI Stable manifest.
  --initDir <dir>       Scaffold a fresh rolling-beta recapture workspace (manifest, checklist, runbook).
  --appBundle <path>    Packaged .app bundle path to check Info.plist version alignment.
  --force               Allow --initDir to overwrite an existing manifest in that directory.
  --markdown            Print a Markdown runbook instead of JSON.
  --compact             Print single-line JSON.
  --help                Show this help.
`)
}

export function parseArgs(argv: string[]): VisibleExperienceRecaptureCliOptions | null {
  const options: VisibleExperienceRecaptureCliOptions = {
    mode: 'check',
    force: false,
    markdown: false,
    pretty: true
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') continue

    if (arg === '--help' || arg === '-h') {
      printUsage()
      return null
    }
    if (arg === '--mode') {
      const value = argv[++i]
      if (value !== 'check' && value !== 'plan') {
        throw new Error(`Invalid --mode value: ${String(value)}`)
      }
      options.mode = value
      continue
    }
    if (arg === '--manifest') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --manifest')
      options.manifest = value
      continue
    }
    if (arg === '--initDir') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --initDir')
      options.initDir = value
      continue
    }
    if (arg === '--appBundle') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --appBundle')
      options.appBundle = value
      continue
    }
    if (arg === '--force') {
      options.force = true
      continue
    }
    if (arg === '--markdown') {
      options.markdown = true
      continue
    }
    if (arg === '--compact') {
      options.pretty = false
      continue
    }

    throw new Error(`Unknown argument: ${arg}`)
  }

  return options
}

function normalizeEvidenceText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function normalizeEvidenceTag(value: string): string {
  return value.replace(/\s+/g, '').trim().toUpperCase()
}

async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export async function inspectPackagedBundleAlignment(
  appBundlePath: string,
  currentVersion: string
): Promise<PackagedBundleAlignment> {
  const resolved = path.resolve(appBundlePath)
  const exists = await pathExists(resolved)
  const bundleVersion = exists ? await readAppBundleVersion(resolved) : null

  return {
    path: resolved,
    exists,
    bundleVersion,
    matchesCurrentVersion: Boolean(exists && bundleVersion && bundleVersion === currentVersion)
  }
}

export async function buildRollingBetaRecaptureReport(params: {
  manifestPath: string
  manifest?: CoreAppVisibleExperienceManifest
  appBundlePath?: string
  currentVersionOverride?: string
}): Promise<RollingBetaRecaptureReport> {
  const resolvedManifestPath = path.resolve(params.manifestPath)
  const manifest = params.manifest ?? parseManifest(await readFile(resolvedManifestPath, 'utf8'))
  const currentVersion =
    typeof params.currentVersionOverride === 'string'
      ? params.currentVersionOverride.trim()
      : await readCurrentCoreAppVersion()
  if (!currentVersion) {
    throw new Error('Current CoreApp package version is unavailable')
  }

  const evaluation = await evaluateVisibleExperienceManifest(
    manifest,
    {
      input: resolvedManifestPath,
      requireAllPassed: true,
      requireArtifactPaths: true,
      requireVisualArtifacts: true,
      requireCheckedEvidence: true,
      requireEvidenceTags: true,
      requireCurrentVersion: true,
      requireExistingArtifacts: true,
      requireNonEmptyArtifacts: true,
      pretty: true
    },
    currentVersion
  )

  const baselineAligned = manifest.baselineVersion === currentVersion
  const manifestDir = path.dirname(resolvedManifestPath)
  const itemsById = new Map(manifest.surfaces.map((item) => [item.id, item]))
  const surfaces: SurfaceRecapturePlanItem[] = []

  for (const surface of COREAPP_VISIBLE_EXPERIENCE_SURFACES) {
    const item = itemsById.get(surface.id)
    const checked = new Set(
      (item?.checkedEvidence ?? []).map((entry) => normalizeEvidenceText(entry)).filter(Boolean)
    )
    const missingEvidenceCount = surface.requiredEvidence.filter(
      (req) => !checked.has(normalizeEvidenceText(req))
    ).length

    const recordedTags = new Set(
      (item?.evidenceTags ?? []).map((tag) => normalizeEvidenceTag(tag)).filter(Boolean)
    )
    const missingEvidenceTags = (surface.requiredEvidenceTags ?? []).filter(
      (tag) => !recordedTags.has(normalizeEvidenceTag(tag))
    )

    const referencedArtifacts = [
      ...new Set([
        ...(item?.artifactPaths ?? []),
        ...Object.values(item?.evidenceTagArtifacts ?? {}).flat()
      ])
    ].filter((artifactPath) => artifactPath.trim())

    const missingArtifacts: string[] = []
    for (const artifactPath of referencedArtifacts) {
      const target = path.isAbsolute(artifactPath)
        ? artifactPath
        : path.resolve(manifestDir, artifactPath)
      if (!(await fileExistsNonEmpty(target))) {
        missingArtifacts.push(artifactPath)
      }
    }

    const currentStatus = item?.status ?? 'missing'
    const surfaceFailedInGate = evaluation.gate.failures.some((failure) =>
      failure.includes(`: ${surface.id}`)
    )
    const needsRecapture =
      !baselineAligned ||
      currentStatus !== 'passed' ||
      missingEvidenceCount > 0 ||
      missingEvidenceTags.length > 0 ||
      missingArtifacts.length > 0 ||
      referencedArtifacts.length === 0 ||
      surfaceFailedInGate

    const commandEntry = SURFACE_RECAPTURE_COMMANDS[surface.id] ?? {
      command: 'corepack pnpm -C "apps/core-app" run visible:experience:readiness',
      notes: 'Collect real packaged evidence on the current rolling-beta build.'
    }

    surfaces.push({
      id: surface.id,
      group: surface.group,
      title: surface.title,
      requiresVisualArtifact: surface.requiresVisualArtifact,
      currentStatus,
      baselineAligned,
      needsRecapture,
      missingEvidenceCount,
      missingEvidenceTags,
      missingArtifacts,
      probeCommand: commandEntry.command,
      notes: commandEntry.notes
    })
  }

  const packagedBundle = await inspectPackagedBundleAlignment(
    params.appBundlePath ?? DEFAULT_APP_BUNDLE_PATH,
    currentVersion
  )

  const gateFailures = [...evaluation.gate.failures]
  if (!packagedBundle.exists) {
    gateFailures.push(`Packaged app bundle missing: ${packagedBundle.path}`)
  } else if (!packagedBundle.matchesCurrentVersion) {
    gateFailures.push(
      `Packaged app bundle version mismatch: bundle=${packagedBundle.bundleVersion ?? 'unknown'}, current=${currentVersion} (${packagedBundle.path})`
    )
  }

  const gate: CoreAppVisibleExperienceGate = {
    passed: gateFailures.length === 0,
    failures: gateFailures
  }

  const displayManifestPath = path.relative(CORE_APP_ROOT, resolvedManifestPath).replace(/\\/g, '/')

  return {
    schema: 'coreapp-visible-experience-recapture/v1',
    currentVersion,
    manifestPath: resolvedManifestPath,
    manifestBaselineVersion: manifest.baselineVersion,
    baselineAligned,
    activeSurfaceCount: COREAPP_VISIBLE_EXPERIENCE_SURFACES.length,
    passedActiveSurfaceCount: surfaces.filter((item) => !item.needsRecapture).length,
    surfacesNeedingRecapture: surfaces.filter((item) => item.needsRecapture).length,
    retiredSurfaceIdsInManifest: evaluation.retiredSurfaceIds,
    retiredSurfaceRegistry: RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS,
    unknownSurfaceIdsInManifest: evaluation.unknownSurfaceIds,
    duplicateSurfaceIdsInManifest: evaluation.duplicateSurfaceIds,
    packagedBundle,
    gate,
    strictVerifyCommand: buildRollingBetaRecommendedCommand(displayManifestPath),
    surfaces
  }
}

export function renderRollingBetaRecaptureRunbook(report: RollingBetaRecaptureReport): string {
  const lines = [
    `# CoreApp Rolling-Beta Visible Experience Recapture Runbook (${report.currentVersion})`,
    '',
    `- Current CoreApp package version: \`${report.currentVersion}\``,
    `- Manifest baseline version: \`${report.manifestBaselineVersion}\` (${report.baselineAligned ? 'aligned' : 'STALE — recapture required'})`,
    `- Active required surfaces: \`${report.activeSurfaceCount}\` (\`${report.passedActiveSurfaceCount}/${report.activeSurfaceCount}\` current-version ready, \`${report.surfacesNeedingRecapture}\` needing recapture)`,
    `- Retired Assistant surfaces (excluded from active gate): ${report.retiredSurfaceRegistry.map((id) => `\`${id}\``).join(', ')}`,
    `- Retired surfaces still present in manifest: ${report.retiredSurfaceIdsInManifest.length > 0 ? report.retiredSurfaceIdsInManifest.map((id) => `\`${id}\``).join(', ') : '_none_'}`,
    `- Packaged bundle (\`${report.packagedBundle.path}\`): ${report.packagedBundle.exists ? `version \`${report.packagedBundle.bundleVersion ?? 'unknown'}\` (${report.packagedBundle.matchesCurrentVersion ? 'matches current' : 'MISMATCH — rebuild required'})` : 'missing — build packaged app first'}`,
    `- Strict current-version gate: **${report.gate.passed ? 'PASSED' : `FAILED (${report.gate.failures.length} failure(s))`}**`,
    '',
    '## 1. Preflight Readiness',
    '',
    '```bash',
    'corepack pnpm -C "apps/core-app" run visible:experience:readiness',
    '```',
    '',
    '## 2. Active Surface Recapture Checklist (11 Surfaces)',
    '',
    '| # | Surface | Group | Visual | Current Status | Needs Recapture | Command / Notes |',
    '| ---: | --- | --- | --- | --- | --- | --- |'
  ]

  report.surfaces.forEach((surface, index) => {
    const gapParts: string[] = []
    if (surface.missingEvidenceCount > 0) {
      gapParts.push(`${surface.missingEvidenceCount} unchecked evidence`)
    }
    if (surface.missingEvidenceTags.length > 0) {
      gapParts.push(`missing tags: ${surface.missingEvidenceTags.join(', ')}`)
    }
    if (surface.missingArtifacts.length > 0) {
      gapParts.push(`${surface.missingArtifacts.length} missing artifact(s)`)
    }
    const detail = gapParts.length > 0 ? `${surface.notes} (${gapParts.join('; ')})` : surface.notes
    lines.push(
      `| ${index + 1} | \`${surface.id}\` | ${surface.group} | ${surface.requiresVisualArtifact ? 'yes' : 'no'} | ${surface.currentStatus} | ${surface.needsRecapture ? 'YES' : 'no'} | \`${surface.probeCommand}\` — ${detail} |`
    )
  })

  if (report.gate.failures.length > 0) {
    lines.push('', '## 3. Current Strict Gate Failures', '')
    for (const failure of report.gate.failures) {
      lines.push(`- ${failure}`)
    }
  }

  lines.push(
    '',
    `## ${report.gate.failures.length > 0 ? '4' : '3'}. Final Strict Verification (--requireCurrentVersion)`,
    '',
    '```bash',
    report.strictVerifyCommand,
    '```',
    ''
  )

  return `${lines.join('\n').trimEnd()}\n`
}

export async function initializeRollingBetaRecaptureWorkspace(params: {
  initDir: string
  appBundlePath?: string
  force?: boolean
  currentVersionOverride?: string
  generatedAt?: string
}): Promise<{
  manifestPath: string
  checklistPath: string
  runbookPath: string
  report: RollingBetaRecaptureReport
}> {
  const resolvedDir = path.resolve(params.initDir)
  const manifestPath = path.join(resolvedDir, 'coreapp-visible-experience-manifest.json')
  const checklistPath = path.join(resolvedDir, 'COREAPP_VISIBLE_EXPERIENCE_CHECKLIST.md')
  const runbookPath = path.join(resolvedDir, 'RECAPTURE_RUNBOOK.md')

  if (!params.force && (await pathExists(manifestPath))) {
    throw new Error(
      `Refusing to overwrite existing visible experience manifest without --force: ${manifestPath}`
    )
  }

  const currentVersion =
    typeof params.currentVersionOverride === 'string'
      ? params.currentVersionOverride.trim()
      : await readCurrentCoreAppVersion()
  if (!currentVersion) {
    throw new Error('Current CoreApp package version is unavailable')
  }

  const relativeEvidenceDir = path.relative(CORE_APP_ROOT, resolvedDir).replace(/\\/g, '/')
  const relativeManifestPath = path.relative(CORE_APP_ROOT, manifestPath).replace(/\\/g, '/')
  const { manifest, checklistMarkdown } = buildRollingBetaVisibleExperienceTemplate({
    baselineVersion: currentVersion,
    evidenceDir: relativeEvidenceDir,
    output: relativeManifestPath,
    generatedAt: params.generatedAt
  })

  await mkdir(resolvedDir, { recursive: true })
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await writeFile(checklistPath, checklistMarkdown, 'utf8')

  const report = await buildRollingBetaRecaptureReport({
    manifestPath,
    manifest,
    appBundlePath: params.appBundlePath,
    currentVersionOverride: currentVersion
  })
  await writeFile(runbookPath, renderRollingBetaRecaptureRunbook(report), 'utf8')

  return {
    manifestPath,
    checklistPath,
    runbookPath,
    report
  }
}

function isDirectExecution(metaUrl: string): boolean {
  const argvPath = process.argv[1]
  if (!argvPath) return false
  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return path.resolve(argvPath) === path.resolve(fileURLToPath(metaUrl))
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (!options) return

  if (options.initDir) {
    const initialized = await initializeRollingBetaRecaptureWorkspace({
      initDir: options.initDir,
      appBundlePath: options.appBundle,
      force: options.force
    })
    if (options.markdown) {
      process.stdout.write(renderRollingBetaRecaptureRunbook(initialized.report))
    } else {
      console.log(
        JSON.stringify(
          {
            initialized: {
              manifestPath: initialized.manifestPath,
              checklistPath: initialized.checklistPath,
              runbookPath: initialized.runbookPath
            },
            report: initialized.report
          },
          null,
          options.pretty ? 2 : 0
        )
      )
    }
    return
  }

  const report = await buildRollingBetaRecaptureReport({
    manifestPath: options.manifest ?? DEFAULT_MANIFEST_PATH,
    appBundlePath: options.appBundle
  })

  if (options.markdown) {
    process.stdout.write(renderRollingBetaRecaptureRunbook(report))
  } else {
    console.log(JSON.stringify(report, null, options.pretty ? 2 : 0))
  }

  if (options.mode === 'check' && !report.gate.passed) {
    process.exitCode = 1
  }
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
