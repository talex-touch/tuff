import { toast } from '@talex-touch/tuffex/utils'
import { registerTuffexFxSurface } from '@talex-touch/tuffex-fx/surface-provider'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { applyTheme } from './composables/useMobileTheme'
import { i18n } from './i18n'
import { createMobileRouter } from './router'
import { mobileTelemetry } from './services/mobile-telemetry'
import '@talex-touch/tuffex/base.css'
import 'uno.css'
import './styles/mobile.css'

applyTheme()
registerTuffexFxSurface()

const app = createApp(App)
const pinia = createPinia()
const router = createMobileRouter()

// Zero-PII unhandled error & rejection hooks (L098)
app.config.errorHandler = (err) => {
  mobileTelemetry.record({
    eventType: 'unhandled_error',
    errorCode: err,
  })
}

if (hasWindow()) {
  window.addEventListener('unhandledrejection', (event) => {
    mobileTelemetry.record({
      eventType: 'unhandled_rejection',
      errorCode: event.reason,
    })
  })
}

app.use(pinia)
app.use(i18n)
app.use(router)
app.mount('#app')

if (import.meta.env.PROD && hasWindow() && hasNavigator() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
      .then((reg) => {
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing
          if (!worker)
            return
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              toast({
                title: i18n.global.t('toast.updateReady'),
                variant: 'info',
              })
            }
          })
        })
      })
      .catch((error) => {
        console.warn('[tuff-mobile] service worker registration failed', error)
      })
  })
}
