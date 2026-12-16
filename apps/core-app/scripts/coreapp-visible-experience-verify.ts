#!/usr/bin/env tsx
import { realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  COREAPP_VISIBLE_EXPERIENCE_EVIDENCE_SCHEMA,
  COREAPP_VISIBLE_EXPERIENCE_SURFACES,
  verifyCoreAppVisibleExperienceManifest
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'
import type {
  CoreAppVisibleExperienceGate,
  CoreAppVisibleExperienceGateOptions,
  CoreAppVisibleExperienceManifest
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'

export const RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS = [
  'assistant-floating-ball-entry',
  'assistant-screenshot-translate'
] as const

export const ACTIVE_VISIBLE_EXPERIENCE_SURFACE_IDS = new Set<string>(
  COREAPP_VISIBLE_EXPERIENCE_SURFACES.map((surface) => surface.id)
)

const RETIRED_SURFACE_ID_SET = new Set<string>(RETIRED_VISIBLE_EXPERIENCE_SURFACE_IDS)

export interface VisibleExperienceVerifyCliOptions extends CoreAppVisibleExperienceGateOptions {
  input?: string
  requireExistingArtifacts?: boolean
  requireCurrentVersion?: boolean
  rejectRetiredSurfaces?: boolean
  requireNonEmptyArtifacts?: boolean
  pretty: boolean
}

export interface VisibleExperienceVerifyEvaluation {
  manifest: CoreAppVisibleExperienceManifest
  gate: CoreAppVisibleExperienceGate
  activeSurfaceCount: number
  retiredSurfaceIds: string[]
  unknownSurfaceIds: string[]
  duplicateSurfaceIds: string[]
}

function printUsage(): void {
  console.log(`Usage:
  corepack pnpm -C "apps/core-app" run visible:experience:verify -- --input <manifest.json> [options]

Options:
  --input <path>              Read visible experience manifest JSON. Defaults to stdin.
  --requireAllPassed          Require every required visible surface to be passed.
  --requireArtifactPaths      Require artifact paths for every required visible surface.
  --requireVisualArtifacts    Require screenshot/recording artifacts for visual surfaces.
  --requireCheckedEvidence    Require every required evidence checklist item to be checked.
  --requireEvidenceTags       Require every required evidence tag, such as AI-STABLE ids, to be checked.
  --requireCurrentVersion     Require manifest baselineVersion to match this CoreApp package and reject retired surfaces.
  --rejectRetiredSurfaces     Reject retired Assistant surfaces even when checking a historical baseline.
  --requireExistingArtifacts  Require every referenced active-surface artifact path to exist on disk.
  --requireNonEmptyArtifacts  Require referenced active-surface artifact paths to be non-empty files.
  --compact                   Print single-line JSON.
  --help                      Show this help.
`)
}

export function parseArgs(argv: string[]): VisibleExperienceVerifyCliOptions | null {
  const options: VisibleExperienceVerifyCliOptions = {
    pretty: true
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') continue

    if (arg === '--help' || arg === '-h') {
      printUsage()
      return null
    }
    if (arg === '--input') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --input')
      options.input = value
      continue
    }
    if (arg === '--requireAllPassed') {
      options.requireAllPassed = true
      continue
    }
    if (arg === '--requireArtifactPaths') {
      options.requireArtifactPaths = true
      continue
    }
    if (arg === '--requireVisualArtifacts') {
      options.requireVisualArtifacts = true
      options.requireArtifactPaths = true
      continue
    }
    if (arg === '--requireCheckedEvidence') {
      options.requireCheckedEvidence = true
      continue
    }
    if (arg === '--requireEvidenceTags') {
      options.requireEvidenceTags = true
      continue
    }
    if (arg === '--requireCurrentVersion') {
      options.requireCurrentVersion = true
      continue
    }
    if (arg === '--rejectRetiredSurfaces') {
      options.rejectRetiredSurfaces = true
      continue
    }
    if (arg === '--requireExistingArtifacts') {
      options.requireExistingArtifacts = true
      options.requireArtifactPaths = true
      continue
    }
    if (arg === '--requireNonEmptyArtifacts') {
      options.requireNonEmptyArtifacts = true
      options.requireExistingArtifacts = true
      options.requireArtifactPaths = true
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

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readInput(options: VisibleExperienceVerifyCliOptions): Promise<string> {
  if (options.input) return readFile(options.input, 'utf8')
  return readStdin()
}

export function parseManifest(raw: string): CoreAppVisibleExperienceManifest {
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object')
    throw new Error('CoreApp visible experience manifest JSON must be an object')

  const manifest = parsed as Partial<CoreAppVisibleExperienceManifest>
  if (manifest.schema !== COREAPP_VISIBLE_EXPERIENCE_EVIDENCE_SCHEMA) {
    throw new Error(`Unsupported visible experience manifest schema: ${String(manifest.schema)}`)
  }
  if (!Array.isArray(manifest.surfaces) || typeof manifest.baselineVersion !== 'string') {
    throw new Error('CoreApp visible experience manifest JSON is missing required fields')
  }

  return {
    ...(manifest as CoreAppVisibleExperienceManifest),
    surfaces: manifest.surfaces.map((item) => ({
      ...item,
      artifactPaths: Array.isArray(item.artifactPaths) ? item.artifactPaths : [],
      checkedEvidence: Array.isArray(item.checkedEvidence) ? item.checkedEvidence : [],
      evidenceTags: Array.isArray(item.evidenceTags) ? item.evidenceTags : [],
      evidenceTagArtifacts:
        item.evidenceTagArtifacts && typeof item.evidenceTagArtifacts === 'object'
          ? item.evidenceTagArtifacts
          : {}
    }))
  }
}

export function inspectManifestSurfaces(manifest: CoreAppVisibleExperienceManifest): {
  activeSurfaceCount: number
  retiredSurfaceIds: string[]
  unknownSurfaceIds: string[]
  duplicateSurfaceIds: string[]
} {
  const seen = new Set<string>()
  const duplicateSurfaceIds: string[] = []
  const retiredSurfaceIds: string[] = []
  const unknownSurfaceIds: string[] = []
  let activeSurfaceCount = 0

  for (const item of manifest.surfaces) {
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (seen.has(id)) {
      if (!duplicateSurfaceIds.includes(id)) duplicateSurfaceIds.push(id)
      continue
    }
    seen.add(id)

    if (ACTIVE_VISIBLE_EXPERIENCE_SURFACE_IDS.has(id)) {
      activeSurfaceCount += 1
    } else if (RETIRED_SURFACE_ID_SET.has(id)) {
      retiredSurfaceIds.push(id)
    } else {
      unknownSurfaceIds.push(id)
    }
  }

  return {
    activeSurfaceCount,
    retiredSurfaceIds,
    unknownSurfaceIds,
    duplicateSurfaceIds
  }
}

export function validateSurfaceRegistry(
  manifest: CoreAppVisibleExperienceManifest,
  options: Pick<
    VisibleExperienceVerifyCliOptions,
    'requireCurrentVersion' | 'rejectRetiredSurfaces'
  >
): {
  failures: string[]
  activeSurfaceCount: number
  retiredSurfaceIds: string[]
  unknownSurfaceIds: string[]
  duplicateSurfaceIds: string[]
} {
  const inspection = inspectManifestSurfaces(manifest)
  const failures: string[] = []

  for (const id of inspection.duplicateSurfaceIds) {
    failures.push(`Duplicate visible experience surface item: ${id}`)
  }

  for (const id of inspection.unknownSurfaceIds) {
    failures.push(`Unknown visible experience surface item: ${id}`)
  }

  if (options.requireCurrentVersion || options.rejectRetiredSurfaces) {
    for (const id of inspection.retiredSurfaceIds) {
      failures.push(
        `Retired visible experience surface item must be removed from current-version manifest: ${id}`
      )
    }
  }

  return {
    failures,
    ...inspection
  }
}

export function collectArtifactPaths(manifest: CoreAppVisibleExperienceManifest): string[] {
  return [
    ...new Set(
      manifest.surfaces
        .filter((item) => ACTIVE_VISIBLE_EXPERIENCE_SURFACE_IDS.has(item.id))
        .flatMap((item) => [
          ...item.artifactPaths,
          ...Object.values(item.evidenceTagArtifacts ?? {}).flat()
        ])
    )
  ].filter((artifactPath) => artifactPath.trim())
}

export async function validateArtifactFiles(
  manifest: CoreAppVisibleExperienceManifest,
  options: Pick<
    VisibleExperienceVerifyCliOptions,
    'input' | 'requireExistingArtifacts' | 'requireNonEmptyArtifacts'
  >
): Promise<string[]> {
  if (!options.requireExistingArtifacts && !options.requireNonEmptyArtifacts) return []

  const failures: string[] = []
  const baseDir = options.input ? path.dirname(path.resolve(options.input)) : process.cwd()

  for (const artifactPath of collectArtifactPaths(manifest)) {
    const resolvedPath = path.isAbsolute(artifactPath)
      ? artifactPath
      : path.resolve(baseDir, artifactPath)

    try {
      const stats = await stat(resolvedPath)
      if (options.requireNonEmptyArtifacts && (!stats.isFile() || stats.size === 0)) {
        failures.push(`Visible experience artifact is empty or not a file: ${artifactPath}`)
      }
    } catch {
      failures.push(`Visible experience artifact does not exist: ${artifactPath}`)
    }
  }

  return failures
}

export async function readCurrentCoreAppVersion(
  packageJsonUrl: URL = new URL('../package.json', import.meta.url)
): Promise<string> {
  const packageJson = JSON.parse(await readFile(packageJsonUrl, 'utf8')) as { version?: unknown }
  return typeof packageJson.version === 'string' ? packageJson.version.trim() : ''
}

export async function validateCurrentVersion(
  manifest: CoreAppVisibleExperienceManifest,
  options: Pick<VisibleExperienceVerifyCliOptions, 'requireCurrentVersion'>,
  currentVersionOverride?: string
): Promise<string[]> {
  if (!options.requireCurrentVersion) return []

  const currentVersion =
    typeof currentVersionOverride === 'string'
      ? currentVersionOverride.trim()
      : await readCurrentCoreAppVersion()
  if (!currentVersion) {
    return ['Current CoreApp package version is unavailable']
  }
  if (manifest.baselineVersion === currentVersion) return []

  return [
    `Visible experience baseline version mismatch: manifest=${manifest.baselineVersion}, current=${currentVersion}`
  ]
}

export async function evaluateVisibleExperienceManifest(
  manifest: CoreAppVisibleExperienceManifest,
  options: VisibleExperienceVerifyCliOptions,
  currentVersionOverride?: string
): Promise<VisibleExperienceVerifyEvaluation> {
  const gate = verifyCoreAppVisibleExperienceManifest(manifest, options)
  const surfaceCheck = validateSurfaceRegistry(manifest, options)
  gate.failures.push(...surfaceCheck.failures)
  gate.failures.push(...(await validateCurrentVersion(manifest, options, currentVersionOverride)))
  gate.failures.push(...(await validateArtifactFiles(manifest, options)))
  gate.passed = gate.failures.length === 0

  return {
    manifest,
    gate,
    activeSurfaceCount: surfaceCheck.activeSurfaceCount,
    retiredSurfaceIds: surfaceCheck.retiredSurfaceIds,
    unknownSurfaceIds: surfaceCheck.unknownSurfaceIds,
    duplicateSurfaceIds: surfaceCheck.duplicateSurfaceIds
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

  const manifest = parseManifest(await readInput(options))
  const { gate } = await evaluateVisibleExperienceManifest(manifest, options)

  console.log(JSON.stringify({ ...manifest, gate }, null, options.pretty ? 2 : 0))

  if (!gate.passed) process.exitCode = 1
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
