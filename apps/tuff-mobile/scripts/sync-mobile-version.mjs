#!/usr/bin/env node

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const MOBILE_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(MOBILE_ROOT, '../..')

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.(\d+))?$/i
const MAX_PLAY_VERSION_CODE = 2_100_000_000

/**
 * Derive Apple-compliant CFBundleShortVersionString (strict 3-part MAJOR.MINOR.PATCH),
 * Android versionName, and strictly monotonic buildNumber / versionCode from a release
 * tag or semver string.
 */
export function parseMobileReleaseVersion(rawInput, options = {}) {
  const trimmed = String(rawInput ?? '').trim()
  const match = SEMVER_RE.exec(trimmed)
  if (!match) {
    throw new Error(`Invalid mobile release version "${trimmed}". Expected MAJOR.MINOR.PATCH[-beta.N]`)
  }

  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const preLabel = match[4] ? match[4].toLowerCase() : null
  const preNum = match[5] ? Number(match[5]) : null

  if (major > 200 || minor > 99 || patch > 99) {
    throw new Error(`Semver component out of mobile versionCode bounds: ${trimmed}`)
  }

  const marketingVersion = `${major}.${minor}.${patch}`
  const androidVersionName = preLabel && preNum !== null
    ? `${marketingVersion}-${preLabel}.${preNum}`
    : marketingVersion
  const channel = preLabel ? 'beta' : 'release'

  let buildNumber
  const overrideRaw = options.buildNumberOverride
  if (overrideRaw !== undefined && overrideRaw !== null && String(overrideRaw).trim() !== '') {
    const parsed = Number(overrideRaw)
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PLAY_VERSION_CODE) {
      throw new Error(`Invalid buildNumberOverride "${overrideRaw}"`)
    }
    buildNumber = parsed
  }
  else {
    // Monotonic layout: MMM_mm_pp_bbb (fits comfortably below Google Play's 2,100,000,000 cap).
    // Beta builds occupy 001..899, stable release occupies 900..999 (+ optional runNumber offset).
    const runOffset = Number.isSafeInteger(Number(options.runNumber)) && Number(options.runNumber) > 0
      ? Number(options.runNumber) % 99
      : 0
    const channelSlot = preLabel && preNum !== null
      ? Math.min(899, Math.max(1, preNum))
      : 900 + runOffset
    buildNumber = major * 10_000_000 + minor * 100_000 + patch * 1_000 + channelSlot
  }

  return {
    rawVersion: androidVersionName,
    marketingVersion,
    androidVersionName,
    buildNumber,
    androidVersionCode: buildNumber,
    channel,
  }
}

export function resolveDefaultVersion(repoRoot = REPO_ROOT, mobileRoot = MOBILE_ROOT) {
  const corePkgPath = join(repoRoot, 'apps/core-app/package.json')
  const mobilePkgPath = join(mobileRoot, 'package.json')
  if (existsSync(corePkgPath)) {
    const corePkg = JSON.parse(readFileSync(corePkgPath, 'utf8'))
    if (typeof corePkg.version === 'string' && SEMVER_RE.test(corePkg.version)) {
      return corePkg.version
    }
  }
  const mobilePkg = JSON.parse(readFileSync(mobilePkgPath, 'utf8'))
  return mobilePkg.version || '1.0.0'
}

export function applyMobileVersion(mobileRoot, info, options = {}) {
  const updated = []

  if (options.writePackage) {
    const pkgPath = join(mobileRoot, 'package.json')
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (pkg.version !== info.androidVersionName) {
        pkg.version = info.androidVersionName
        writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
        updated.push(pkgPath)
      }
    }
  }

  // iOS Xcode project.pbxproj (supports both Expo `ios/Tuff.xcodeproj` and legacy `ios/App/App.xcodeproj`)
  const pbxprojCandidates = [
    join(mobileRoot, 'ios/Tuff.xcodeproj/project.pbxproj'),
    join(mobileRoot, 'ios/App/App.xcodeproj/project.pbxproj'),
  ]
  for (const pbxprojPath of pbxprojCandidates) {
    if (existsSync(pbxprojPath)) {
      const prev = readFileSync(pbxprojPath, 'utf8')
      const next = prev
        .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${info.marketingVersion};`)
        .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${info.buildNumber};`)
      if (next !== prev) {
        writeFileSync(pbxprojPath, next, 'utf8')
        updated.push(pbxprojPath)
      }
    }
  }

  // iOS Info.plist
  const plistCandidates = [
    join(mobileRoot, 'ios/Tuff/Info.plist'),
    join(mobileRoot, 'ios/App/App/Info.plist'),
  ]
  for (const plistPath of plistCandidates) {
    if (existsSync(plistPath)) {
      const prev = readFileSync(plistPath, 'utf8')
      const next = prev
        .replace(
          /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/g,
          `$1${info.marketingVersion}$2`,
        )
        .replace(
          /(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/g,
          `$1${info.buildNumber}$2`,
        )
      if (next !== prev) {
        writeFileSync(plistPath, next, 'utf8')
        updated.push(plistPath)
      }
    }
  }

  // Android build.gradle
  const gradlePath = join(mobileRoot, 'android/app/build.gradle')
  if (existsSync(gradlePath)) {
    const prev = readFileSync(gradlePath, 'utf8')
    const next = prev
      .replace(/versionCode\s+\d+/g, `versionCode ${info.androidVersionCode}`)
      .replace(/versionName\s+"[^"]*"/g, `versionName "${info.androidVersionName}"`)
    if (next !== prev) {
      writeFileSync(gradlePath, next, 'utf8')
      updated.push(gradlePath)
    }
  }

  return updated
}

function parseCliArgs(argv) {
  const out = {
    version: '',
    buildNumber: '',
    runNumber: process.env.GITHUB_RUN_NUMBER || '',
    write: false,
    writePackage: false,
    githubOutput: process.env.GITHUB_OUTPUT || '',
    emitGithubOutput: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--version' && argv[i + 1]) {
      out.version = argv[++i]
    }
    else if (arg === '--build-number' && argv[i + 1]) {
      out.buildNumber = argv[++i]
    }
    else if (arg === '--run-number' && argv[i + 1]) {
      out.runNumber = argv[++i]
    }
    else if (arg === '--write') {
      out.write = true
    }
    else if (arg === '--write-package') {
      out.write = true
      out.writePackage = true
    }
    else if (arg === '--github-output') {
      out.emitGithubOutput = true
    }
  }
  return out
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const versionInput = args.version || process.env.GITHUB_REF_NAME || resolveDefaultVersion()
  const info = parseMobileReleaseVersion(versionInput, {
    buildNumberOverride: args.buildNumber || undefined,
    runNumber: args.runNumber || undefined,
  })
  const updatedFiles = args.write
    ? applyMobileVersion(MOBILE_ROOT, info, { writePackage: args.writePackage })
    : []

  if (args.emitGithubOutput && args.githubOutput) {
    const lines = [
      `raw_version=${info.rawVersion}`,
      `marketing_version=${info.marketingVersion}`,
      `android_version_name=${info.androidVersionName}`,
      `build_number=${info.buildNumber}`,
      `android_version_code=${info.androidVersionCode}`,
      `channel=${info.channel}`,
    ]
    appendFileSync(args.githubOutput, `${lines.join('\n')}\n`, 'utf8')
  }

  process.stdout.write(`${JSON.stringify({ ...info, updatedFiles }, null, 2)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main()
}
