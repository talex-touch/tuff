#!/usr/bin/env tsx
import { realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  buildCoreAppVisibleExperienceManifest,
  renderCoreAppVisibleExperienceEvidenceTemplate,
  type CoreAppVisibleExperienceManifest
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'
import { readCurrentCoreAppVersion } from './coreapp-visible-experience-verify'

export interface VisibleExperienceTemplateCliOptions {
  evidenceDir: string
  output?: string
  writeChecklist: boolean
  pretty: boolean
}

const DEFAULT_EVIDENCE_DIR = 'evidence/coreapp-visible'

function printUsage(): void {
  console.log(`Usage:
  corepack pnpm -C "apps/core-app" run visible:experience:template -- [options]

Options:
  --evidenceDir <dir>   Evidence directory used in manifest paths. Default: evidence/coreapp-visible.
  --output <path>       Write manifest JSON to a file in addition to stdout.
  --writeChecklist      Write CoreApp visible experience checklist next to the manifest.
  --compact             Print single-line JSON.
  --help                Show this help.
`)
}

export function parseArgs(argv: string[]): VisibleExperienceTemplateCliOptions | null {
  const options: VisibleExperienceTemplateCliOptions = {
    evidenceDir: DEFAULT_EVIDENCE_DIR,
    writeChecklist: false,
    pretty: true
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') continue

    if (arg === '--help' || arg === '-h') {
      printUsage()
      return null
    }
    if (arg === '--evidenceDir') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --evidenceDir')
      options.evidenceDir = value
      continue
    }
    if (arg === '--output') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --output')
      options.output = value
      continue
    }
    if (arg === '--writeChecklist') {
      options.writeChecklist = true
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

function normalizePosixPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '') || DEFAULT_EVIDENCE_DIR
}

export function buildRollingBetaRecommendedCommand(manifestPath: string): string {
  const normalizedManifestPath = manifestPath.replace(/\\/g, '/')
  return `corepack pnpm -C "apps/core-app" run visible:experience:verify -- --input "${normalizedManifestPath}" --requireAllPassed --requireArtifactPaths --requireVisualArtifacts --requireCheckedEvidence --requireEvidenceTags --requireExistingArtifacts --requireNonEmptyArtifacts --requireCurrentVersion`
}

export function buildRollingBetaVisibleExperienceTemplate(params: {
  baselineVersion: string
  evidenceDir?: string
  output?: string
  generatedAt?: string
}): {
  manifest: CoreAppVisibleExperienceManifest
  checklistMarkdown: string
  manifestOutputPath: string
  checklistOutputPath: string
} {
  const evidenceDir = normalizePosixPath(params.evidenceDir ?? DEFAULT_EVIDENCE_DIR)
  const manifestOutputPath =
    params.output ?? `${evidenceDir}/coreapp-visible-experience-manifest.json`
  const manifest = buildCoreAppVisibleExperienceManifest({
    baselineVersion: params.baselineVersion,
    generatedAt: params.generatedAt,
    evidenceDir
  })
  manifest.verification = {
    recommendedCommand: buildRollingBetaRecommendedCommand(manifestOutputPath)
  }

  const checklistDir = params.output
    ? path.dirname(path.resolve(params.output))
    : path.resolve(evidenceDir)
  const checklistOutputPath = path.join(checklistDir, 'COREAPP_VISIBLE_EXPERIENCE_CHECKLIST.md')

  return {
    manifest,
    checklistMarkdown: renderCoreAppVisibleExperienceEvidenceTemplate(manifest),
    manifestOutputPath,
    checklistOutputPath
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

  const baselineVersion = await readCurrentCoreAppVersion()
  if (!baselineVersion) {
    throw new Error('Current CoreApp package version is unavailable')
  }

  const { manifest, checklistMarkdown, manifestOutputPath, checklistOutputPath } =
    buildRollingBetaVisibleExperienceTemplate({
      baselineVersion,
      evidenceDir: options.evidenceDir,
      output: options.output
    })
  const output = `${JSON.stringify(manifest, null, options.pretty ? 2 : 0)}\n`

  if (options.output) {
    await mkdir(path.dirname(path.resolve(manifestOutputPath)), { recursive: true })
    await writeFile(manifestOutputPath, output, 'utf8')
  }

  if (options.writeChecklist) {
    await mkdir(path.dirname(checklistOutputPath), { recursive: true })
    await writeFile(checklistOutputPath, checklistMarkdown, 'utf8')
  }

  process.stdout.write(output)
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
