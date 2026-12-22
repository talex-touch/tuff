#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { applyMobileVersion, parseMobileReleaseVersion, resolveDefaultVersion } from './sync-mobile-version.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const MOBILE_ROOT = resolve(__dirname, '..')

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function serializePlistValue(value, indent = '\t') {
  if (typeof value === 'boolean') {
    return `${indent}<${value ? 'true' : 'false'}/>`
  }
  if (typeof value === 'number') {
    return `${indent}<integer>${value}</integer>`
  }
  if (typeof value === 'string') {
    return `${indent}<string>${escapeXml(value)}</string>`
  }
  if (Array.isArray(value)) {
    const inner = value.map(item => serializePlistValue(item, `${indent}\t`)).join('\n')
    return `${indent}<array>\n${inner}\n${indent}</array>`
  }
  if (value && typeof value === 'object') {
    const inner = Object.entries(value)
      .map(([k, v]) => `${indent}\t<key>${escapeXml(k)}</key>\n${serializePlistValue(v, `${indent}\t`)}`)
      .join('\n')
    return `${indent}<dict>\n${inner}\n${indent}</dict>`
  }
  return `${indent}<string/>`
}

function findBalancedTagEnd(xml, openStart, tagName) {
  const openToken = `<${tagName}>`
  const closeToken = `</${tagName}>`
  let depth = 0
  let cursor = openStart
  while (cursor < xml.length) {
    const nextOpen = xml.indexOf(openToken, cursor)
    const nextClose = xml.indexOf(closeToken, cursor)
    if (nextClose === -1)
      return -1
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1
      cursor = nextOpen + openToken.length
    }
    else {
      depth -= 1
      cursor = nextClose + closeToken.length
      if (depth === 0)
        return cursor
    }
  }
  return -1
}

/**
 * Idempotently upsert top-level keys from Info.plist.overlay.json into an iOS Info.plist.
 * Uses a depth-tracking scanner so nested `<array>` / `<dict>` blocks (e.g. `CFBundleURLTypes`)
 * are replaced cleanly without regex over- or under-matching.
 */
export function patchIosInfoPlistXml(plistXml, overlay) {
  let out = plistXml
  for (const [key, value] of Object.entries(overlay)) {
    const entryBlock = `\t<key>${escapeXml(key)}</key>\n${serializePlistValue(value, '\t')}`
    const keyMarker = `<key>${escapeXml(key)}</key>`
    const keyIdx = out.indexOf(keyMarker)

    if (keyIdx !== -1) {
      let lineStart = keyIdx
      while (lineStart > 0 && (out[lineStart - 1] === ' ' || out[lineStart - 1] === '\t'))
        lineStart -= 1

      let valStart = keyIdx + keyMarker.length
      while (valStart < out.length && /\s/.test(out[valStart]))
        valStart += 1

      let valEnd = -1
      if (out.startsWith('<true/>', valStart))
        valEnd = valStart + '<true/>'.length
      else if (out.startsWith('<false/>', valStart))
        valEnd = valStart + '<false/>'.length
      else if (out.startsWith('<string/>', valStart))
        valEnd = valStart + '<string/>'.length
      else {
        const tagMatch = /^<(string|integer|real|date|data|array|dict)>/.exec(out.slice(valStart))
        if (tagMatch)
          valEnd = findBalancedTagEnd(out, valStart, tagMatch[1])
      }

      if (valEnd !== -1) {
        out = `${out.slice(0, lineStart)}${entryBlock}${out.slice(valEnd)}`
        continue
      }
    }

    out = out.replace(/<\/dict>\s*<\/plist>/, `${entryBlock}\n</dict>\n</plist>`)
  }
  return out
}

export function resolvePinnedCapacitorPackages(platform = 'all', mobileRoot = MOBILE_ROOT) {
  const lockPath = join(mobileRoot, 'native/capacitor-plugins.lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const entries = { ...(lock.common ?? {}) }
  if (platform === 'ios' || platform === 'all') {
    Object.assign(entries, lock.platforms?.ios ?? {})
  }
  if (platform === 'android' || platform === 'all') {
    Object.assign(entries, lock.platforms?.android ?? {})
  }
  return Object.entries(entries).map(([name, version]) => `${name}@${version}`)
}

/**
 * Idempotently patch AndroidManifest.xml with Tuff companion permissions,
 * networkSecurityConfig, Share-Sheet intake, and `tuff://pair` + `tuff://action` + `https://tuff.tagzxia.com/pair` deep links.
 */
export function patchAndroidManifestXml(manifestXml) {
  let out = manifestXml
  const requiredPermissions = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.CAMERA',
    'android.permission.RECORD_AUDIO',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.USE_BIOMETRIC',
    'android.permission.FOREGROUND_SERVICE',
  ]
  for (const perm of requiredPermissions) {
    if (!out.includes(perm)) {
      out = out.replace(
        /<application\b/,
        `    <uses-permission android:name="${perm}" />\n\n    <application`,
      )
    }
  }
  if (!out.includes('android:networkSecurityConfig')) {
    out = out.replace(
      /<application\b/,
      '<application\n        android:networkSecurityConfig="@xml/network_security_config"',
    )
  }
  if (!out.includes('android:allowBackup')) {
    out = out.replace(
      /<application\b/,
      '<application\n        android:allowBackup="false"',
    )
  }
  if (!out.includes('android:scheme="tuff"')) {
    const deepLinkFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="tuff" android:host="pair" />
                <data android:scheme="tuff" android:host="action" />
                <data android:scheme="tuff" android:host="session" />
            </intent-filter>
            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="tuff.tagzxia.com" android:pathPrefix="/pair" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
                <data android:mimeType="image/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>`
    out = out.replace(/(<\/intent-filter>)/, `$1${deepLinkFilter}`)
  }
  return out
}

/**
 * Inject release signingConfig hook driven exclusively by environment variables
 * (`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`).
 */
export function patchAndroidBuildGradle(gradleSource) {
  if (gradleSource.includes('TUFF_RELEASE_SIGNING_CONFIG')) {
    return gradleSource
  }
  const signingSnippet = `
    // TUFF_RELEASE_SIGNING_CONFIG
    signingConfigs {
        release {
            def keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (keystorePath) {
                storeFile file(keystorePath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
`
  let out = gradleSource.replace(/buildTypes\s*\{/, `${signingSnippet}\n    buildTypes {`)
  out = out.replace(
    /release\s*\{/,
    'release {\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) { signingConfig signingConfigs.release }',
  )
  return out
}

function runCmd(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' })
}

function generateIosAppIcon(mobileRoot) {
  const svgPath = join(mobileRoot, 'public/icons/icon-512.svg')
  const iconDir = join(mobileRoot, 'ios/App/App/Assets.xcassets/AppIcon.appiconset')
  if (!existsSync(svgPath) || !existsSync(iconDir)) {
    return
  }
  const targetPng = join(iconDir, 'AppIcon-512@2x.png')
  try {
    execFileSync('magick', ['-background', '#0a0a0a', '-density', '384', svgPath, '-resize', '1024x1024', targetPng], {
      stdio: 'ignore',
    })
    return
  }
  catch {
    // Fallback to rsvg-convert if ImageMagick is absent on the runner.
  }
  try {
    execFileSync('rsvg-convert', ['-w', '1024', '-h', '1024', svgPath, '-o', targetPng], { stdio: 'ignore' })
  }
  catch {
    // Keep Capacitor default icon if no SVG rasterizer is installed.
  }
}

function applyNativeOverlays(mobileRoot, platform) {
  if (platform === 'ios' || platform === 'all') {
    const plistPath = join(mobileRoot, 'ios/App/App/Info.plist')
    const overlayPath = join(mobileRoot, 'native/ios/Info.plist.overlay.json')
    if (existsSync(plistPath) && existsSync(overlayPath)) {
      const overlay = JSON.parse(readFileSync(overlayPath, 'utf8'))
      const next = patchIosInfoPlistXml(readFileSync(plistPath, 'utf8'), overlay)
      writeFileSync(plistPath, next, 'utf8')
      generateIosAppIcon(mobileRoot)
    }
    const iosBridgeTargetDir = join(mobileRoot, 'ios/App/App/TuffCompanion')
    const iosSources = [
      'TuffCompanionPlugin.swift',
      'TuffLiveActivityWidget.swift',
      'TuffAppIntents.swift',
      'TuffShareExtension.swift',
    ]
    if (existsSync(join(mobileRoot, 'ios/App/App'))) {
      mkdirSync(iosBridgeTargetDir, { recursive: true })
      for (const file of iosSources) {
        const src = join(mobileRoot, 'native/ios', file)
        if (existsSync(src))
          copyFileSync(src, join(iosBridgeTargetDir, file))
      }
    }
  }

  if (platform === 'android' || platform === 'all') {
    const xmlDir = join(mobileRoot, 'android/app/src/main/res/xml')
    const netCfgSrc = join(mobileRoot, 'native/android/network_security_config.xml')
    const shortcutsSrc = join(mobileRoot, 'native/android/shortcuts.xml')
    if (existsSync(join(mobileRoot, 'android/app/src/main'))) {
      mkdirSync(xmlDir, { recursive: true })
      if (existsSync(netCfgSrc))
        copyFileSync(netCfgSrc, join(xmlDir, 'network_security_config.xml'))
      if (existsSync(shortcutsSrc))
        copyFileSync(shortcutsSrc, join(xmlDir, 'shortcuts.xml'))

      const ktTargetDir = join(mobileRoot, 'android/app/src/main/java/com/talextouch/tuff/mobile')
      mkdirSync(ktTargetDir, { recursive: true })
      for (const file of ['TuffCompanionPlugin.kt', 'TuffCompanionWidget.kt']) {
        const src = join(mobileRoot, 'native/android', file)
        if (existsSync(src))
          copyFileSync(src, join(ktTargetDir, file))
      }
    }
    const manifestPath = join(mobileRoot, 'android/app/src/main/AndroidManifest.xml')
    if (existsSync(manifestPath)) {
      const next = patchAndroidManifestXml(readFileSync(manifestPath, 'utf8'))
      writeFileSync(manifestPath, next, 'utf8')
    }
    const gradlePath = join(mobileRoot, 'android/app/build.gradle')
    if (existsSync(gradlePath)) {
      const next = patchAndroidBuildGradle(readFileSync(gradlePath, 'utf8'))
      writeFileSync(gradlePath, next, 'utf8')
    }
  }
}

function main() {
  const argv = process.argv.slice(2)
  let platform = 'all'
  let version = ''
  let buildNumber = ''
  let overlaysOnly = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--platform' && argv[i + 1]) {
      platform = argv[++i]
    }
    else if (arg === '--version' && argv[i + 1]) {
      version = argv[++i]
    }
    else if (arg === '--build-number' && argv[i + 1]) {
      buildNumber = argv[++i]
    }
    else if (arg === '--overlays-only') {
      overlaysOnly = true
    }
  }

  if (!['ios', 'android', 'all'].includes(platform)) {
    throw new Error(`Unsupported --platform "${platform}". Expected ios | android | all`)
  }

  const versionInfo = parseMobileReleaseVersion(version || resolveDefaultVersion(), {
    buildNumberOverride: buildNumber || undefined,
    runNumber: process.env.GITHUB_RUN_NUMBER || undefined,
  })

  if (!overlaysOnly) {
    if (!existsSync(join(MOBILE_ROOT, 'dist/index.html'))) {
      throw new Error('apps/tuff-mobile/dist/index.html missing. Run `pnpm -C apps/tuff-mobile run build` first.')
    }
    const capBin = join(MOBILE_ROOT, 'node_modules/.bin/cap')
    const runCap = (capArgs) => {
      if (existsSync(capBin)) {
        runCmd(capBin, capArgs, MOBILE_ROOT)
      }
      else {
        runCmd('npx', ['--yes', '@capacitor/cli@7', ...capArgs], MOBILE_ROOT)
      }
    }

    if ((platform === 'ios' || platform === 'all') && !existsSync(join(MOBILE_ROOT, 'ios'))) {
      runCap(['add', 'ios'])
    }
    if ((platform === 'android' || platform === 'all') && !existsSync(join(MOBILE_ROOT, 'android'))) {
      runCap(['add', 'android'])
    }
    if (platform === 'all') {
      runCap(['sync'])
    }
    else {
      runCap(['sync', platform])
    }
  }

  applyNativeOverlays(MOBILE_ROOT, platform)
  const updatedFiles = applyMobileVersion(MOBILE_ROOT, versionInfo)

  process.stdout.write(`${JSON.stringify({ ok: true, platform, version: versionInfo, updatedFiles }, null, 2)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main()
}
