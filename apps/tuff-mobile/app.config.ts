import type { ConfigContext, ExpoConfig } from 'expo/config'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function resolveVersionMeta(): {
  marketingVersion: string
  androidVersionName: string
  buildNumber: number
  channel: string
} {
  const envVersion = process.env.TUFF_MOBILE_VERSION?.trim()
  const envBuild = process.env.TUFF_MOBILE_BUILD_NUMBER?.trim()
  const envChannel = process.env.TUFF_MOBILE_CHANNEL?.trim()

  let raw = envVersion
  if (!raw) {
    try {
      const corePkg = JSON.parse(
        readFileSync(resolve(__dirname, '../core-app/package.json'), 'utf8'),
      ) as { version?: string }
      raw = corePkg.version
    }
    catch {
      raw = '2.4.17-beta.11'
    }
  }

  const normalized = (raw || '2.4.17-beta.11').replace(/^v/, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.(\d+))?$/i.exec(normalized)
  const major = match ? Number(match[1]) : 2
  const minor = match ? Number(match[2]) : 4
  const patch = match ? Number(match[3]) : 17
  const preLabel = match?.[4]?.toLowerCase() ?? null
  const preNum = match?.[5] ? Number(match[5]) : null

  const marketingVersion = `${major}.${minor}.${patch}`
  const androidVersionName = preLabel && preNum !== null
    ? `${marketingVersion}-${preLabel}.${preNum}`
    : marketingVersion
  const channel = envChannel || (preLabel ? 'beta' : 'release')

  const parsedBuild = envBuild ? Number(envBuild) : Number.NaN
  const slot = preLabel && preNum !== null ? Math.min(899, Math.max(1, preNum)) : 900
  const buildNumber = Number.isSafeInteger(parsedBuild) && parsedBuild > 0
    ? parsedBuild
    : major * 10_000_000 + minor * 100_000 + patch * 1_000 + slot

  return { marketingVersion, androidVersionName, buildNumber, channel }
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const versionMeta = resolveVersionMeta()

  return {
    ...config,
    name: 'Tuff',
    slug: 'tuff-mobile',
    scheme: 'tuff',
    version: versionMeta.marketingVersion,
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',
    backgroundColor: '#0b0d11',
    ios: {
      bundleIdentifier: 'com.talextouch.tuff.mobile',
      buildNumber: String(versionMeta.buildNumber),
      supportsTablet: true,
      backgroundColor: '#0b0d11',
      associatedDomains: ['applinks:tuff.tagzxia.com'],
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
        NSCameraUsageDescription:
          'Scan Tuff Desktop QR pairing codes to establish an end-to-end encrypted companion session.',
        NSMicrophoneUsageDescription:
          'Hold to dictate voice instructions to your desktop Tuff agents.',
        NSSpeechRecognitionUsageDescription:
          'Transcribe voice instructions before sending end-to-end encrypted messages to Tuff Desktop.',
        NSLocalNetworkUsageDescription:
          'Connect directly over local Wi-Fi to your paired Tuff Desktop host with low-latency E2EE.',
        NSFaceIDUsageDescription:
          'Protect paired E2EE host credentials and verify sensitive session actions.',
        NSBonjourServices: ['_tuff-companion._tcp'],
      },
    },
    android: {
      package: 'com.talextouch.tuff.mobile',
      versionCode: versionMeta.buildNumber,
      backgroundColor: '#0b0d11',
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.png',
        backgroundColor: '#0b0d11',
      },
      permissions: [
        'android.permission.INTERNET',
        'android.permission.ACCESS_NETWORK_STATE',
        'android.permission.CAMERA',
        'android.permission.RECORD_AUDIO',
        'android.permission.POST_NOTIFICATIONS',
      ],
      intentFilters: [
        {
          action: 'VIEW',
          data: [{ scheme: 'tuff', host: 'pair' }],
          category: ['BROWSABLE', 'DEFAULT'],
        },
        {
          action: 'VIEW',
          autoVerify: true,
          data: [{ scheme: 'https', host: 'tuff.tagzxia.com', pathPrefix: '/pair' }],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
    },
    plugins: [
      'expo-router',
      'expo-secure-store',
      [
        'expo-camera',
        {
          cameraPermission:
            'Scan Tuff Desktop QR pairing codes to establish an end-to-end encrypted companion session.',
        },
      ],
      [
        'expo-splash-screen',
        {
          backgroundColor: '#0b0d11',
          image: './assets/splash-icon.png',
          imageWidth: 160,
        },
      ],
      './plugins/with-tuff-android-signing.js',
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      mobileVersion: versionMeta.androidVersionName,
      mobileBuildNumber: String(versionMeta.buildNumber),
      mobileChannel: versionMeta.channel,
    },
  }
}
