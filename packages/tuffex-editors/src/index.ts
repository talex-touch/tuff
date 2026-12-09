import type { App, Plugin } from 'vue'
import * as components from './components'

export * from './components'

function install(app: App) {
  for (const key in components) {
    const candidate = (components as Record<string, unknown>)[key] as Plugin | undefined
    if (candidate && typeof (candidate as { install?: unknown }).install === 'function')
      app.use(candidate)
  }
}

export default install
