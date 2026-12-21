#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const MOBILE_ROOT = resolve(__dirname, '..')

const FORBIDDEN_HEAVY_MARKERS = [
  'THREE.WebGLRenderer',
  'echartsInstance',
  'xterm-screen',
  'cm-editor',
  'mermaidAPI',
]

const REQUIRED_DIST_FILES = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  '_headers',
  '_redirects',
  '.well-known/apple-app-site-association',
  '.well-known/assetlinks.json',
  'icons/icon-192.svg',
  'icons/icon-512.svg',
  'icons/apple-touch-icon.svg',
]

const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export function verifyCapacitorPluginLock(mobileRoot = MOBILE_ROOT) {
  const errors = []
  const lockPath = join(mobileRoot, 'native/capacitor-plugins.lock.json')
  if (!existsSync(lockPath)) {
    return { ok: false, errors: ['Missing native/capacitor-plugins.lock.json'] }
  }
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    const allEntries = [
      ...Object.entries(lock.common ?? {}),
      ...Object.entries(lock.platforms?.ios ?? {}),
      ...Object.entries(lock.platforms?.android ?? {}),
    ]
    if (allEntries.length === 0) {
      errors.push('capacitor-plugins.lock.json contains no pinned packages')
    }
    for (const [pkg, version] of allEntries) {
      if (typeof version !== 'string' || !EXACT_SEMVER_RE.test(version)) {
        errors.push(`Non-pinned Capacitor plugin version for ${pkg}: "${String(version)}"`)
      }
    }
  }
  catch (err) {
    errors.push(`Invalid capacitor-plugins.lock.json: ${err instanceof Error ? err.message : String(err)}`)
  }
  return { ok: errors.length === 0, errors }
}

export function verifyMobileDistBundle(distDir = join(MOBILE_ROOT, 'dist')) {
  const errors = []
  for (const rel of REQUIRED_DIST_FILES) {
    if (!existsSync(join(distDir, rel))) {
      errors.push(`Missing required dist file: ${rel}`)
    }
  }

  const assetsDir = join(distDir, '_mobile')
  if (!existsSync(assetsDir)) {
    errors.push('Missing dist/_mobile assets directory')
  }
  else {
    const jsFiles = readdirSync(assetsDir).filter(name => name.endsWith('.js'))
    if (jsFiles.length === 0) {
      errors.push('No JS bundles found in dist/_mobile')
    }
    for (const file of jsFiles) {
      const content = readFileSync(join(assetsDir, file), 'utf8')
      for (const marker of FORBIDDEN_HEAVY_MARKERS) {
        if (content.includes(marker)) {
          errors.push(`Heavy desktop dependency marker "${marker}" leaked into mobile chunk ${file}`)
        }
      }
    }
  }

  return { ok: errors.length === 0, errors }
}

export function auditReleaseSecrets(env = process.env) {
  const has = key => Boolean(env[key] && String(env[key]).trim().length > 0)

  const iosSigning = ['IOS_DIST_CERT_P12_BASE64', 'IOS_DIST_CERT_PASSWORD', 'IOS_PROVISIONING_PROFILE_BASE64']
  const ascUpload = ['APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_API_KEY_CONTENT']
  const androidSigning = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']
  const pwaDeploy = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']

  return {
    iosTestFlightReady: [...iosSigning, ...ascUpload].every(has),
    missingIosSigning: iosSigning.filter(k => !has(k)),
    missingAscUpload: ascUpload.filter(k => !has(k)),
    androidSignedReady: androidSigning.every(has),
    missingAndroidSigning: androidSigning.filter(k => !has(k)),
    androidPlayReady: has('ANDROID_PLAY_SERVICE_ACCOUNT_JSON'),
    pwaDeployReady: pwaDeploy.every(has),
    missingPwaDeploy: pwaDeploy.filter(k => !has(k)),
  }
}

function main() {
  const argv = process.argv.slice(2)
  const checkBundle = argv.includes('--check-bundle')
  const checkSecrets = argv.includes('--check-secrets')
  const requireIos = argv.includes('--require-ios')
  const requireAndroid = argv.includes('--require-android')

  const result = { ok: true }

  if (checkBundle || !checkSecrets) {
    const bundle = verifyMobileDistBundle()
    const pluginLock = verifyCapacitorPluginLock()
    result.bundle = bundle
    result.pluginLock = pluginLock
    if (!bundle.ok || !pluginLock.ok) {
      result.ok = false
    }
  }

  if (checkSecrets) {
    const secrets = auditReleaseSecrets()
    result.secrets = secrets
    if (requireIos && !secrets.iosTestFlightReady) {
      result.ok = false
    }
    if (requireAndroid && !secrets.androidSignedReady) {
      result.ok = false
    }
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  if (!result.ok) {
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main()
}
