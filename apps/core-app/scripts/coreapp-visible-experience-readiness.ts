#!/usr/bin/env tsx
import { realpathSync } from 'node:fs'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  buildCoreAppVisibleExperienceCaptureReadiness,
  type CoreAppVisibleExperienceReadinessReport
} from '../src/main/modules/platform/coreapp-visible-experience-evidence'
import { readCurrentCoreAppVersion } from './coreapp-visible-experience-verify'

export interface VisibleExperienceReadinessCliOptions {
  appBundle?: string
  browserSmokeReport?: string
  electronDevCaptureReport?: string
  remoteDebuggingUrl?: string
  screenRecording?: 'granted' | 'denied' | 'unchecked'
  output?: string
  pretty: boolean
}

const CORE_APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_APP_BUNDLE = 'dist/mac-arm64/tuff.app'
const DEFAULT_BROWSER_SMOKE_REPORT =
  '../../docs/engineering/reports/coreapp-visible-browser-smoke-2026-05-17/README.md'
const DEFAULT_ELECTRON_DEV_CAPTURE_REPORT =
  '../../docs/engineering/reports/coreapp-visible-electron-dev-capture-2026-05-17/README.md'

function printUsage(): void {
  console.log(`Usage:
  corepack pnpm -C "apps/core-app" run visible:experience:readiness -- [options]

Options:
  --appBundle <path>                 Packaged .app bundle path. Default: apps/core-app/dist/mac-arm64/tuff.app.
  --browserSmokeReport <path>        Browser-only smoke boundary report path.
  --electronDevCaptureReport <path>  Electron dev capture report path.
  --remoteDebuggingUrl <url>         Optional Electron remote debugging /json URL to probe.
  --screenRecording <state>          macOS Screen Recording state: granted, denied, unchecked.
  --output <path>                    Write readiness JSON to a file in addition to stdout.
  --compact                          Print single-line JSON.
  --help                             Show this help.
`)
}

export function parseArgs(argv: string[]): VisibleExperienceReadinessCliOptions | null {
  const options: VisibleExperienceReadinessCliOptions = {
    screenRecording: 'unchecked',
    pretty: true
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') continue

    if (arg === '--help' || arg === '-h') {
      printUsage()
      return null
    }
    if (arg === '--appBundle') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --appBundle')
      options.appBundle = value
      continue
    }
    if (arg === '--browserSmokeReport') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --browserSmokeReport')
      options.browserSmokeReport = value
      continue
    }
    if (arg === '--electronDevCaptureReport') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --electronDevCaptureReport')
      options.electronDevCaptureReport = value
      continue
    }
    if (arg === '--remoteDebuggingUrl') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --remoteDebuggingUrl')
      options.remoteDebuggingUrl = value
      continue
    }
    if (arg === '--screenRecording') {
      const value = argv[++i]
      if (value !== 'granted' && value !== 'denied' && value !== 'unchecked') {
        throw new Error(`Invalid --screenRecording value: ${String(value)}`)
      }
      options.screenRecording = value
      continue
    }
    if (arg === '--output') {
      const value = argv[++i]
      if (!value) throw new Error('Missing value for --output')
      options.output = value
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

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function extractPlistString(raw: string, key: string): string | null {
  const pattern = new RegExp(`<key>${escapeRegExp(key)}</key>\\s*<string>([^<]*)</string>`)
  return raw.match(pattern)?.[1]?.trim() ?? null
}

export async function readAppBundleVersion(appBundlePath: string): Promise<string | null> {
  const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist')
  const raw = await readTextIfExists(plistPath)
  if (!raw) return null
  return (
    extractPlistString(raw, 'CFBundleShortVersionString') ??
    extractPlistString(raw, 'CFBundleVersion')
  )
}

async function defaultProbeRemoteDebugging(url: string | undefined): Promise<boolean> {
  if (!url) return false
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 2_000)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) return false
    const payload = (await response.json()) as unknown
    return Array.isArray(payload) && payload.length > 0
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}

export async function buildReadinessReport(
  options: VisibleExperienceReadinessCliOptions,
  deps: {
    expectedVersion?: string
    probeRemoteDebugging?: (url: string | undefined) => Promise<boolean>
  } = {}
): Promise<CoreAppVisibleExperienceReadinessReport> {
  const expectedVersion = deps.expectedVersion ?? (await readCurrentCoreAppVersion())
  const appBundlePath = options.appBundle
    ? path.resolve(options.appBundle)
    : path.resolve(CORE_APP_ROOT, DEFAULT_APP_BUNDLE)
  const appBundleExists = await exists(appBundlePath)
  const appBundleVersion = appBundleExists ? await readAppBundleVersion(appBundlePath) : null
  const browserSmokePath = options.browserSmokeReport
    ? path.resolve(options.browserSmokeReport)
    : path.resolve(CORE_APP_ROOT, DEFAULT_BROWSER_SMOKE_REPORT)
  const browserSmokeText = await readTextIfExists(browserSmokePath)
  const electronDevCapturePath = options.electronDevCaptureReport
    ? path.resolve(options.electronDevCaptureReport)
    : path.resolve(CORE_APP_ROOT, DEFAULT_ELECTRON_DEV_CAPTURE_REPORT)
  const electronDevCaptureArchived = await exists(electronDevCapturePath)
  const probeRemote = deps.probeRemoteDebugging ?? defaultProbeRemoteDebugging
  const remoteDebuggingAvailable = await probeRemote(options.remoteDebuggingUrl)
  const electronDevCaptureAttempted =
    Boolean(options.remoteDebuggingUrl) || electronDevCaptureArchived

  return buildCoreAppVisibleExperienceCaptureReadiness({
    expectedVersion,
    packagedArtifact: {
      exists: appBundleExists,
      version: appBundleVersion,
      path: appBundlePath
    },
    browserSmoke: {
      archived: Boolean(browserSmokeText),
      hasIpcRendererMissingError: Boolean(browserSmokeText?.includes('ipcRenderer')),
      path: browserSmokePath
    },
    electronDevCapture: {
      attempted: electronDevCaptureAttempted,
      remoteDebuggingAvailable,
      path: electronDevCaptureArchived ? electronDevCapturePath : options.remoteDebuggingUrl
    },
    screenRecording: {
      checked: options.screenRecording !== 'unchecked',
      granted: options.screenRecording === 'granted'
    }
  })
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

  const report = await buildReadinessReport(options)
  const output = `${JSON.stringify(report, null, options.pretty ? 2 : 0)}\n`
  if (options.output) {
    const outputPath = path.resolve(options.output)
    await mkdir(path.dirname(outputPath), { recursive: true })
    await writeFile(outputPath, output, 'utf8')
  }
  process.stdout.write(output)
  if (!report.ready) process.exitCode = 1
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
