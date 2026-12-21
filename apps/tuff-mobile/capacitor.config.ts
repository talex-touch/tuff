/**
 * Capacitor 6 / 7 native container configuration for iOS & Android.
 *
 * Typed structurally so the web workspace never requires `@capacitor/cli`
 * as a mandatory build-time dependency until native shells are initialized.
 */
export interface TuffCapacitorConfig {
  appId: string
  appName: string
  webDir: string
  backgroundColor?: string
  server?: {
    androidScheme?: 'https' | 'http'
    iosScheme?: string
    cleartext?: boolean
  }
  ios?: {
    contentInset?: 'automatic' | 'scrollableAxes' | 'never' | 'always'
    preferredContentMode?: 'mobile' | 'desktop' | 'recommended'
    allowsLinkPreview?: boolean
    backgroundColor?: string
  }
  android?: {
    backgroundColor?: string
    allowMixedContent?: boolean
    captureInput?: boolean
    webContentsDebuggingEnabled?: boolean
    adjustMarginsForEdgeToEdge?: 'auto' | 'force' | 'disable'
  }
  plugins?: Record<string, Record<string, unknown>>
}

const config: TuffCapacitorConfig = {
  appId: 'com.talextouch.tuff.mobile',
  appName: 'Tuff',
  webDir: 'dist',
  backgroundColor: '#0a0a0a',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    cleartext: true,
  },
  ios: {
    contentInset: 'never',
    preferredContentMode: 'mobile',
    allowsLinkPreview: false,
    backgroundColor: '#0a0a0a',
  },
  android: {
    backgroundColor: '#0a0a0a',
    allowMixedContent: true,
    captureInput: true,
    adjustMarginsForEdgeToEdge: 'auto',
  },
  plugins: {
    Keyboard: {
      resize: 'none',
      resizeOnFullScreen: true,
      style: 'DARK',
    },
    StatusBar: {
      overlaysWebView: true,
      style: 'DARK',
      backgroundColor: '#0a0a0a',
    },
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: '#0a0a0a',
      showSpinner: false,
    },
  },
}

export default config
