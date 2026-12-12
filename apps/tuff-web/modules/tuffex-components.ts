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
      packages: ['tuffex', 'tuffex-fx'],
      workspaceRoot: WORKSPACE_ROOT,
      useTuffexSource,
      addComponent,
    })

    // Load UnoCSS `icons` layer asynchronously on client boot so entry CSS stays lean.
    addPluginTemplate({
      filename: 'tuff-web-unocss-icons.client.mjs',
      mode: 'client',
      getContents: () => `
import { defineNuxtPlugin } from '#app'

export default defineNuxtPlugin(() => {
  let loaded = false
  const loadIcons = () => {
    if (loaded)
      return
    loaded = true
    void import('uno:icons.css')
  }

  if (typeof queueMicrotask === 'function')
    queueMicrotask(loadIcons)
  else
    setTimeout(loadIcons, 0)
})
`,
    })
  },
})
