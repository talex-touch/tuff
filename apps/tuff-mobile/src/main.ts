import { registerTuffexFxSurface } from '@talex-touch/tuffex-fx/surface-provider'
import { hasNavigator, hasWindow } from '@talex-touch/utils/env'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { applyTheme } from './composables/useMobileTheme'
import { i18n } from './i18n'
import { createMobileRouter } from './router'
import '@talex-touch/tuffex/base.css'
import 'uno.css'
import './styles/mobile.css'

applyTheme()
registerTuffexFxSurface()

const app = createApp(App)
const pinia = createPinia()
const router = createMobileRouter()

app.use(pinia)
app.use(i18n)
app.use(router)
app.mount('#app')

if (import.meta.env.PROD && hasWindow() && hasNavigator() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
