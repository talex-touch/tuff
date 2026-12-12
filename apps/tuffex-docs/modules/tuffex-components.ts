import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { addComponent, addPluginTemplate, defineNuxtModule } from 'nuxt/kit'
import { registerTuffexNuxtComponents } from '../../../packages/tuffex/packages/script/nuxt-components-module.mjs'
import { isTuffexSourceRequested } from '../build/tuffex-dev-mode'

const WORKSPACE_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

export default defineNuxtModule({
  meta: { name: 'tuffex-components' },
  setup(_options, nuxt) {
    const useTuffexSource = isTuffexSourceRequested(
      nuxt.options.dev === true && process.env.NODE_ENV !== 'test',
      process.env,
    )

    registerTuffexNuxtComponents({
      packages: [
        'tuffex',
        'tuffex-fx',
        'tuffex-ai',
        'tuffex-charts',
        'tuffex-editors',
        'tuffex-terminal',
      ],
      workspaceRoot: WORKSPACE_ROOT,
      useTuffexSource,
      addComponent,
    })

    // Split UnoCSS `icons` (shell/nav UI icons) and `demo-icons` (demo-only icons) out of
    // render-blocking `entry.css`. Load `uno:icons.css` immediately on client plugin boot
    // (parallel with hydration, never blocked behind heavy Gallery*Suite Suspense resolution!)
    // so header/sidebar icons paint without a multi-second blank flash, while keeping
    // `uno:demo-icons.css` deferred until Suspense resolves / idle.
    addPluginTemplate({
      filename: 'tuffex-unocss-icons.client.mjs',
      mode: 'client',
      getContents: () => `
import { defineNuxtPlugin } from '#app'

export default defineNuxtPlugin((nuxtApp) => {
  let coreLoaded = false
  let demoLoaded = false

  const loadCoreIcons = () => {
    if (coreLoaded)
      return
    coreLoaded = true
    void import('uno:icons.css')
  }

  const loadDemoIcons = () => {
    if (demoLoaded)
      return
    demoLoaded = true
    void import('uno:demo-icons.css')
  }

  if (typeof queueMicrotask === 'function')
    queueMicrotask(loadCoreIcons)
  else
    setTimeout(loadCoreIcons, 0)

  nuxtApp.hook('app:suspense:resolve', () => {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(loadDemoIcons, { timeout: 250 })
    }
    else {
      setTimeout(loadDemoIcons, 0)
    }
  })
})
`,
    })
  },
})
