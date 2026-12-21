const { copyFileSync, existsSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require('expo/config-plugins')

/**
 * Injects:
 * 1. Env-driven Android release signing (`ANDROID_KEYSTORE_PATH`, etc.)
 * 2. Local network cleartext security config (`@xml/network_security_config`) so LAN ws:// works on Android.
 */
function withTuffAndroidSigning(config) {
  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const src = join(modConfig.modRequest.projectRoot, 'native/android/network_security_config.xml')
      const xmlDir = join(modConfig.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      if (existsSync(src)) {
        mkdirSync(xmlDir, { recursive: true })
        copyFileSync(src, join(xmlDir, 'network_security_config.xml'))
      }
      return modConfig
    },
  ])

  config = withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0]
    if (app?.$) {
      app.$['android:networkSecurityConfig'] = '@xml/network_security_config'
      app.$['android:usesCleartextTraffic'] = 'true'
    }
    return modConfig
  })

  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents
    if (!contents.includes('TUFF_RELEASE_SIGNING_CONFIG')) {
      const snippet = `
    // TUFF_RELEASE_SIGNING_CONFIG
    signingConfigs {
        tuffRelease {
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
      contents = contents.replace(/buildTypes\s*\{/, `${snippet}\n    buildTypes {`)
      if (contents.includes('signingConfig signingConfigs.debug')) {
        contents = contents.replace(
          /release\s*\{([\s\S]*?)signingConfig signingConfigs\.debug/,
          'release {$1signingConfig System.getenv("ANDROID_KEYSTORE_PATH") ? signingConfigs.tuffRelease : signingConfigs.debug',
        )
      }
      else {
        contents = contents.replace(
          /release\s*\{/,
          'release {\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) { signingConfig signingConfigs.tuffRelease }',
        )
      }
    }
    modConfig.modResults.contents = contents
    return modConfig
  })

  return config
}

module.exports = withTuffAndroidSigning
