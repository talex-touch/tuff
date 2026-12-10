import type { App, Plugin } from 'vue'
import * as components from './components'
import { registerTuffexFx, registerTuffexFxSurface, TxSurfaceProvider } from './surface-provider'

export * from './components'
export { registerTuffexFx, registerTuffexFxSurface, TxSurfaceProvider }

function install(app: App) {
  registerTuffexFxSurface()
  app.component('TxSurfaceProvider', TxSurfaceProvider)
  for (const key in components) {
    const candidate = (components as Record<string, unknown>)[key] as Plugin | undefined
    if (candidate && typeof (candidate as { install?: unknown }).install === 'function')
      app.use(candidate)
  }
}

export default install
