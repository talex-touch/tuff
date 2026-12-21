#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const MOBILE_ROOT = resolve(__dirname, '..')

const REQUIRED_EXPO_FILES = [
  'app.config.ts',
  'babel.config.js',
  'metro.config.js',
  'app/_layout.tsx',
  'app/(tabs)/_layout.tsx',
  'assets/icon.png',
  'assets/adaptive-icon.png',
  'assets/splash-icon.png',
]

export function verifyExpoMobileConfig(mobileRoot = MOBILE_ROOT) {
  const errors = []
  for (const rel of REQUIRED_EXPO_FILES) {
    if (!existsSync(join(mobileRoot, rel))) {
      errors.push(`Missing required Expo mobile file: ${rel}`)
    }
  }

  const tabsLayoutPath = join(mobileRoot, 'app/(tabs)/_layout.tsx')
  if (existsSync(tabsLayoutPath)) {
    const content = readFileSync(tabsLayoutPath, 'utf8')
    if (!content.includes('expo-router/native-tabs')) {
      errors.push('app/(tabs)/_layout.tsx must use native bottom tabs (expo-router/native-tabs)')
    }
  }

  const pkgPath = join(mobileRoot, 'package.json')
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    if (pkg.main !== 'expo-router/entry') {
      errors.push(`package.json main must be "expo-router/entry", got "${String(pkg.main)}"`)
    }
  }

  return { ok: errors.length === 0, errors }
}

export function auditReleaseSecrets(env = process.env) {
  const has = key => Boolean(env[key] && String(env[key]).trim().length > 0)

  const iosSigning = ['IOS_DIST_CERT_P12_BASE64', 'IOS_DIST_CERT_PASSWORD', 'IOS_PROVISIONING_PROFILE_BASE64']
  const ascUpload = ['APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_API_KEY_CONTENT']
  const androidSigning = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']

  return {
    iosTestFlightReady: [...iosSigning, ...ascUpload].every(has),
    missingIosSigning: iosSigning.filter(k => !has(k)),
    missingAscUpload: ascUpload.filter(k => !has(k)),
    androidSignedReady: androidSigning.every(has),
    missingAndroidSigning: androidSigning.filter(k => !has(k)),
    androidPlayReady: has('ANDROID_PLAY_SERVICE_ACCOUNT_JSON'),
  }
}

function main() {
  const argv = process.argv.slice(2)
  const checkConfig = argv.includes('--check-config')
  const checkSecrets = argv.includes('--check-secrets')
  const requireIos = argv.includes('--require-ios')
  const requireAndroid = argv.includes('--require-android')

  const result = { ok: true }

  if (checkConfig || !checkSecrets) {
    const config = verifyExpoMobileConfig()
    result.config = config
    if (!config.ok) {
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
