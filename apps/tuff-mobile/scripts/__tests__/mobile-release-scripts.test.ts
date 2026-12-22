// @vitest-environment node
import { Buffer } from 'node:buffer'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildLocalizationPayloads,
  resolveReleaseNotes,
  signAscJwt,
} from '../asc-testflight-distribute.mjs'
import {
  auditReleaseSecrets,
  verifyCapacitorPluginLock,
  verifyMobileDistBundle,
} from '../mobile-release-preflight.mjs'
import {
  patchAndroidBuildGradle,
  patchAndroidManifestXml,
  patchIosInfoPlistXml,
  resolvePinnedCapacitorPackages,
} from '../prepare-native.mjs'
import {
  applyMobileVersion,
  parseMobileReleaseVersion,
} from '../sync-mobile-version.mjs'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir)
      rmSync(dir, { recursive: true, force: true })
  }
})

describe('sync-mobile-version', () => {
  it('derives Apple 3-part marketingVersion and strictly monotonic build numbers across beta -> stable', () => {
    const beta1 = parseMobileReleaseVersion('v2.4.18-beta.1')
    const beta2 = parseMobileReleaseVersion('v2.4.18-beta.2')
    const stable = parseMobileReleaseVersion('v2.4.18')
    const nextBeta = parseMobileReleaseVersion('v2.4.19-beta.1')

    expect(beta1.marketingVersion).toBe('2.4.18')
    expect(beta1.androidVersionName).toBe('2.4.18-beta.1')
    expect(beta1.channel).toBe('beta')
    expect(stable.channel).toBe('release')

    expect(beta2.buildNumber).toBeGreaterThan(beta1.buildNumber)
    expect(stable.buildNumber).toBeGreaterThan(beta2.buildNumber)
    expect(nextBeta.buildNumber).toBeGreaterThan(stable.buildNumber)
    expect(nextBeta.androidVersionCode).toBeLessThan(2_100_000_000)
  })

  it('rejects malformed versions and applies versions cleanly across iOS & Android files', () => {
    expect(() => parseMobileReleaseVersion('not-a-version')).toThrow(/Invalid mobile release version/)

    const root = makeTempDir('tuff-mobile-ver-')
    mkdirSync(join(root, 'ios/App/App.xcodeproj'), { recursive: true })
    mkdirSync(join(root, 'ios/App/App'), { recursive: true })
    mkdirSync(join(root, 'android/app'), { recursive: true })

    writeFileSync(
      join(root, 'ios/App/App.xcodeproj/project.pbxproj'),
      'MARKETING_VERSION = 1.0.0;\nCURRENT_PROJECT_VERSION = 1;\n',
    )
    writeFileSync(
      join(root, 'ios/App/App/Info.plist'),
      '<plist><dict><key>CFBundleShortVersionString</key><string>1.0.0</string><key>CFBundleVersion</key><string>1</string></dict></plist>',
    )
    writeFileSync(
      join(root, 'android/app/build.gradle'),
      'defaultConfig {\n    versionCode 1\n    versionName "1.0.0"\n}\n',
    )

    const info = parseMobileReleaseVersion('v2.4.18-beta.3')
    const updated = applyMobileVersion(root, info)
    expect(updated).toHaveLength(3)
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8')).toContain(`MARKETING_VERSION = 2.4.18;`)
    expect(readFileSync(join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8')).toContain(`CURRENT_PROJECT_VERSION = ${info.buildNumber};`)
    expect(readFileSync(join(root, 'ios/App/App/Info.plist'), 'utf8')).toContain(`<string>2.4.18</string>`)
    expect(readFileSync(join(root, 'android/app/build.gradle'), 'utf8')).toContain(`versionCode ${info.androidVersionCode}`)
    expect(readFileSync(join(root, 'android/app/build.gradle'), 'utf8')).toContain(`versionName "2.4.18-beta.3"`)
  })
})

describe('prepare-native overlays', () => {
  it('idempotently patches iOS Info.plist with TestFlight compliance, permissions, and tuff:// scheme', () => {
    const basePlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleName</key>
\t<string>Tuff</string>
</dict>
</plist>`
    const overlay = {
      ITSAppUsesNonExemptEncryption: false,
      NSCameraUsageDescription: 'Scan QR codes',
      CFBundleURLTypes: [{ CFBundleURLName: 'pair', CFBundleURLSchemes: ['tuff'] }],
    }
    const once = patchIosInfoPlistXml(basePlist, overlay)
    const twice = patchIosInfoPlistXml(once, overlay)

    expect(once).toContain('<key>ITSAppUsesNonExemptEncryption</key>\n\t<false/>')
    expect(once).toContain('<string>tuff</string>')
    expect(twice).toBe(once)
  })

  it('idempotently patches AndroidManifest.xml and build.gradle signing hook', () => {
    const manifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="Tuff">
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
            </intent-filter>
        </activity>
    </application>
</manifest>`
    const patchedManifest = patchAndroidManifestXml(manifest)
    expect(patchedManifest).toContain('android.permission.CAMERA')
    expect(patchedManifest).toContain('android.permission.POST_NOTIFICATIONS')
    expect(patchedManifest).toContain('android.permission.USE_BIOMETRIC')
    expect(patchedManifest).toContain('android.permission.FOREGROUND_SERVICE')
    expect(patchedManifest).toContain('android:networkSecurityConfig="@xml/network_security_config"')
    expect(patchedManifest).toContain('android:allowBackup="false"')
    expect(patchedManifest).toContain('android:scheme="tuff" android:host="pair"')
    expect(patchedManifest).toContain('android:scheme="tuff" android:host="action"')
    expect(patchedManifest).toContain('android.intent.action.SEND')
    expect(patchedManifest).toContain('android:host="tuff.tagzxia.com"')
    expect(patchAndroidManifestXml(patchedManifest)).toBe(patchedManifest)

    const gradle = 'android {\n    buildTypes {\n        release {\n            minifyEnabled false\n        }\n    }\n}\n'
    const patchedGradle = patchAndroidBuildGradle(gradle)
    expect(patchedGradle).toContain('ANDROID_KEYSTORE_PATH')
    expect(patchAndroidBuildGradle(patchedGradle)).toBe(patchedGradle)
  })
})

describe('asc-testflight-distribute', () => {
  it('signs a cryptographically verifiable ES256 App Store Connect JWT', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

    const token = signAscJwt({
      issuerId: 'issuer-uuid-1234',
      keyId: 'KEYID98765',
      privateKeyPem: privatePem,
      nowSec: 1_766_000_000,
    })

    const [headerB64, payloadB64, sigB64] = token.split('.')
    expect(headerB64).toBeTruthy()
    expect(payloadB64).toBeTruthy()
    expect(sigB64).toBeTruthy()

    const header = JSON.parse(Buffer.from(headerB64!, 'base64url').toString('utf8'))
    const payload = JSON.parse(Buffer.from(payloadB64!, 'base64url').toString('utf8'))
    expect(header).toEqual({ alg: 'ES256', kid: 'KEYID98765', typ: 'JWT' })
    expect(payload).toEqual({
      iss: 'issuer-uuid-1234',
      iat: 1_766_000_000,
      exp: 1_766_000_900,
      aud: 'appstoreconnect-v1',
    })

    const verifier = createVerify('SHA256')
    verifier.update(`${headerB64}.${payloadB64}`)
    verifier.end()
    const valid = verifier.verify(
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sigB64!, 'base64url'),
    )
    expect(valid).toBe(true)
  })

  it('loads bilingual release notes from notes/ when present and builds ASC payloads', () => {
    const repo = makeTempDir('tuff-notes-')
    mkdirSync(join(repo, 'notes'), { recursive: true })
    writeFileSync(join(repo, 'notes/update_2.4.18.en.md'), 'EN release summary')
    writeFileSync(join(repo, 'notes/update_2.4.18.zh.md'), '中文发版摘要')

    const notes = resolveReleaseNotes('v2.4.18', repo)
    expect(notes['en-US']).toBe('EN release summary')
    expect(notes['zh-Hans']).toBe('中文发版摘要')

    const payloads = buildLocalizationPayloads('build-123', notes)
    expect(payloads).toHaveLength(2)
    expect(payloads[0]?.data.relationships.build.data.id).toBe('build-123')
  })
})

describe('mobile-release-preflight', () => {
  it('validates clean PWA dist including Universal Links and pinned Capacitor plugin lock (L098)', () => {
    const dist = makeTempDir('tuff-dist-')
    mkdirSync(join(dist, '_mobile'), { recursive: true })
    mkdirSync(join(dist, 'icons'), { recursive: true })
    mkdirSync(join(dist, '.well-known'), { recursive: true })
    for (const rel of [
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
    ]) {
      writeFileSync(join(dist, rel), 'ok')
    }
    writeFileSync(join(dist, '_mobile/app.js'), 'console.log("clean mobile bundle")')
    expect(verifyMobileDistBundle(dist).ok).toBe(true)

    const lockCheck = verifyCapacitorPluginLock()
    expect(lockCheck.ok).toBe(true)
    const iosPkgs = resolvePinnedCapacitorPackages('ios')
    expect(iosPkgs.some(p => p.startsWith('@capacitor/ios@7.'))).toBe(true)
    expect(iosPkgs.some(p => p.startsWith('@capacitor/push-notifications@7.'))).toBe(true)

    writeFileSync(join(dist, '_mobile/bad.js'), 'new THREE.WebGLRenderer()')
    const check = verifyMobileDistBundle(dist)
    expect(check.ok).toBe(false)
    expect(check.errors.some(err => err.includes('THREE.WebGLRenderer'))).toBe(true)
  })

  it('audits release secret readiness without exposing secret values', () => {
    const empty = auditReleaseSecrets({})
    expect(empty.iosTestFlightReady).toBe(false)
    expect(empty.androidSignedReady).toBe(false)
    expect(empty.pwaDeployReady).toBe(false)

    const full = auditReleaseSecrets({
      IOS_DIST_CERT_P12_BASE64: 'x',
      IOS_DIST_CERT_PASSWORD: 'x',
      IOS_PROVISIONING_PROFILE_BASE64: 'x',
      APPLE_API_KEY_ID: 'x',
      APPLE_API_ISSUER: 'x',
      APPLE_API_KEY_CONTENT: 'x',
      ANDROID_KEYSTORE_BASE64: 'x',
      ANDROID_KEYSTORE_PASSWORD: 'x',
      ANDROID_KEY_ALIAS: 'x',
      ANDROID_KEY_PASSWORD: 'x',
      CLOUDFLARE_ACCOUNT_ID: 'x',
      CLOUDFLARE_API_TOKEN: 'x',
    })
    expect(full.iosTestFlightReady).toBe(true)
    expect(full.androidSignedReady).toBe(true)
    expect(full.pwaDeployReady).toBe(true)
  })
})
